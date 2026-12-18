import { beforeEach, describe, expect, it } from 'vitest';
import { VpnConnectionManager, VpnBusyError, type ConnectTarget, type ManagerDeps } from '../../electron/main/vpn/connection-manager';
import { evaluateVerification, parseIpEcho, fetchPublicIp, type EchoResult } from '../../electron/main/vpn/ip-check';
import { mapRasError } from '../../electron/main/vpn/ras-errors';
import { VpnStatusMonitor } from '../../electron/main/vpn/status-monitor';
import { VERIFICATION_TEXT, vpnHeadline } from '../../shared/vpn/text';
import type { VpnProtocol } from '../../shared/vpn/types';
import { FakeSystem, FakeTimers, conn, flush } from '../helpers/vpn-fakes';

const ENTRY = 'DevBrowser - 0123456789ab';
const REAL = '198.51.100.10';
const VPNIP = '203.0.113.99';

interface Rig {
  sys: FakeSystem;
  timers: FakeTimers;
  mgr: VpnConnectionManager;
  ips: EchoResult[];
  opts: { verify: boolean; auto: boolean; credsOk: boolean; protocol: VpnProtocol; profileExists: boolean };
  fetchCalls: () => number;
  connected: string[];
}

function rig(over: Partial<Rig['opts']> = {}, deps: Partial<ManagerDeps> = {}): Rig {
  const sys = new FakeSystem();
  const timers = new FakeTimers();
  const opts = { verify: true, auto: true, credsOk: true, protocol: 'l2tp' as VpnProtocol, profileExists: true, ...over };
  if (opts.profileExists) sys.profiles.set(ENTRY, conn(ENTRY));
  const ips: EchoResult[] = [];
  let calls = 0;
  const connected: string[] = [];
  const target = (): ConnectTarget => ({
    id: 'p1',
    label: 'Test profile',
    entry: ENTRY,
    server: 'vpn.example.org',
    protocol: opts.protocol,
    openCredentials: async () => {
      if (!opts.credsOk) throw new Error('key store gone');
      return { username: 'vpn', password: 'vpn', psk: 'vpn' };
    },
  });
  const mgr = new VpnConnectionManager({
    system: sys,
    loadTarget: (id) => (id === 'p1' ? target() : undefined),
    fetchIp: async () => {
      calls++;
      return ips.shift() ?? { ok: false, error: 'no more answers' };
    },
    settings: { verifyIp: () => opts.verify, autoReconnect: () => opts.auto },
    onConnected: (id) => connected.push(id),
    timers,
    now: () => 1_700_000_000_000 + timers.now,
    monitorIntervalMs: 5000,
    reconnectDelaysMs: [1000, 2000, 3000],
    verifyRetryDelaysMs: [10, 10],
    connectTimeoutMs: 1000,
    ...deps,
  });
  mgr.setEntryLookup((e) => (e === ENTRY ? 'p1' : undefined));
  return { sys, timers, mgr, ips, opts, fetchCalls: () => calls, connected };
}

/** Lets the fake clock run while an operation that sleeps is in flight. */
async function settle<T>(r: Rig, p: Promise<T>): Promise<T> {
  await flush();
  await r.timers.advance(200);
  return p;
}

const ok = (ip: string): EchoResult => ({ ok: true, ip });
const bad: EchoResult = { ok: false, error: 'down' };

describe('verification logic', () => {
  it('verified only when the IP changed', () => {
    expect(evaluateVerification({ enabled: true, before: ok(REAL), after: ok(VPNIP) })).toBe('verified');
    expect(evaluateVerification({ enabled: true, before: ok(REAL), after: ok(REAL) })).toBe('ip-unchanged');
  });
  it('a missing or failed measurement can never produce "verified"', () => {
    expect(evaluateVerification({ enabled: true, before: ok(REAL), after: bad })).toBe('echo-failed');
    expect(evaluateVerification({ enabled: true, before: ok(REAL), after: null })).toBe('echo-failed');
    expect(evaluateVerification({ enabled: true, before: bad, after: ok(VPNIP) })).toBe('no-baseline');
    expect(evaluateVerification({ enabled: true, before: null, after: ok(VPNIP) })).toBe('no-baseline');
    expect(evaluateVerification({ enabled: false, before: ok(REAL), after: ok(VPNIP) })).toBe('disabled');
  });
  it('wording is honest', () => {
    expect(VERIFICATION_TEXT['ip-unchanged']).toContain('Connected — not verified: traffic may not be going through the VPN');
    expect(VERIFICATION_TEXT.verified).toMatch(/^Connected \(verified\)/);
    for (const k of ['ip-unchanged', 'echo-failed', 'no-baseline'] as const) expect(VERIFICATION_TEXT[k]).toContain('not verified');
  });
  it('parses echo answers strictly', () => {
    expect(parseIpEcho('{"ip":"203.0.113.5"}')).toBe('203.0.113.5');
    expect(parseIpEcho('203.0.113.5\n')).toBe('203.0.113.5');
    expect(parseIpEcho('2001:db8::1')).toBe('2001:db8::1');
    for (const b of ['', '<html>', '{"ip":"nope"}', '{"ip":5}', 'x'.repeat(100), '{bad json', '203.0.113.5; rm']) expect(parseIpEcho(b), b).toBeNull();
  });
  it('the echo fetch reports failures and bad answers as failures', async () => {
    const mk = (res: () => Response | Promise<Response>) => fetchPublicIp(async () => res(), 'https://echo.test/');
    expect(await mk(() => new Response('{"ip":"203.0.113.5"}'))).toEqual({ ok: true, ip: '203.0.113.5' });
    expect(await mk(() => new Response('x', { status: 500 }))).toMatchObject({ ok: false });
    expect(await mk(() => new Response('hello'))).toMatchObject({ ok: false });
    expect(await mk(() => { throw new Error('ECONNRESET'); })).toMatchObject({ ok: false });
    expect(await mk(() => new Response('x', { headers: { 'content-length': '999999' } }))).toMatchObject({ ok: false });
  });
});

describe('connect: success paths', () => {
  let r: Rig;
  beforeEach(() => {
    r = rig();
  });

  it('connected (verified) only after rasdial, Windows status and an IP change all agree', async () => {
    r.ips.push(ok(REAL), ok(VPNIP));
    const seen: string[] = [];
    r.mgr.onChange(() => seen.push(r.mgr.state().phase));
    const s = await r.mgr.connect('p1');
    expect(s).toMatchObject({ phase: 'connected', verification: 'verified', publicIp: VPNIP, previousIp: REAL, reason: null, profileLabel: 'Test profile', protocol: 'l2tp' });
    expect(s.connectedAt).toBe(1_700_000_000_000);
    expect(seen[0]).toBe('connecting');
    expect(seen.at(-1)).toBe('connected');
    expect(vpnHeadline(s)).toBe('Connected (verified)');
    expect(r.sys.connectCalls).toEqual([{ entry: ENTRY, username: 'vpn', password: 'vpn', protocol: 'l2tp' }]);
    expect(r.connected).toEqual(['p1']);
  });

  it('the baseline IP is measured BEFORE rasdial runs', async () => {
    const order: string[] = [];
    r = rig({}, { fetchIp: async () => (order.push('ip'), ok(order.length === 1 ? REAL : VPNIP)) });
    r.sys.connectOutcome = () => (order.push('rasdial'), { ok: true });
    await r.mgr.connect('p1');
    expect(order).toEqual(['ip', 'rasdial', 'ip']);
  });

  it('same public IP after connecting is "not verified: traffic may not be going through the VPN"', async () => {
    r.ips.push(ok(REAL), ok(REAL));
    const s = await r.mgr.connect('p1');
    expect(s).toMatchObject({ phase: 'connected', verification: 'ip-unchanged' });
    expect(vpnHeadline(s)).toBe('Connected — not verified');
  });

  it('IP echo failure after connecting is "not verified" (retried a bounded number of times)', async () => {
    r.ips.push(ok(REAL), bad, bad, bad);
    const s = await settle(r, r.mgr.connect('p1'));
    expect(s).toMatchObject({ phase: 'connected', verification: 'echo-failed', publicIp: null });
    expect(r.fetchCalls()).toBe(4); // 1 baseline + 3 tries
  });

  it('a transient echo failure is retried and can still verify', async () => {
    r.ips.push(ok(REAL), bad, ok(VPNIP));
    expect((await settle(r, r.mgr.connect('p1'))).verification).toBe('verified');
  });

  it('unknown baseline means "not verified"', async () => {
    r.ips.push(bad, ok(VPNIP));
    expect((await r.mgr.connect('p1')).verification).toBe('no-baseline');
  });

  it('IP check disabled: no network call, honest label', async () => {
    r = rig({ verify: false });
    const s = await r.mgr.connect('p1');
    expect(s).toMatchObject({ phase: 'connected', verification: 'disabled' });
    expect(r.fetchCalls()).toBe(0);
  });
});

describe('connect: failure paths', () => {
  it('wrong credentials (691) end in an error, never "connected"', async () => {
    const r = rig();
    r.ips.push(ok(REAL));
    r.sys.connectOutcome = () => ({ ok: false, cancelled: false, failure: mapRasError(691, 'l2tp') });
    const s = await r.mgr.connect('p1');
    expect(s).toMatchObject({ phase: 'error', reason: 'bad_credentials', rasError: 691, verification: null, publicIp: null });
    expect(r.fetchCalls()).toBe(1); // no post-connect measurement
    expect(r.timers.pending()).toBe(0); // no monitor running
  });

  it('809 on L2TP carries the NAT explanation', async () => {
    const r = rig();
    r.ips.push(ok(REAL));
    r.sys.connectOutcome = () => ({ ok: false, cancelled: false, failure: mapRasError(809, 'l2tp') });
    const s = await r.mgr.connect('p1');
    expect(s).toMatchObject({ phase: 'error', reason: 'nat_traversal', rasError: 809 });
    expect(s.hint).toContain('AssumeUDPEncapsulationContextOnSendRule');
  });

  it('timeout is reported as such', async () => {
    const r = rig();
    r.ips.push(ok(REAL));
    r.sys.connectOutcome = () => ({ ok: false, cancelled: false, failure: { reason: 'timeout', message: 'slow', hint: null, code: null } });
    expect(await r.mgr.connect('p1')).toMatchObject({ phase: 'error', reason: 'timeout' });
  });

  it('rasdial success that Windows does not confirm is NOT connected', async () => {
    const r = rig();
    r.ips.push(ok(REAL), ok(VPNIP));
    r.sys.statusAfterConnect = 'Disconnected';
    const s = await r.mgr.connect('p1');
    expect(s).toMatchObject({ phase: 'error', reason: 'status_mismatch', verification: null, publicIp: null });
    expect(r.sys.disconnectCalls).toEqual([ENTRY]);
    expect(r.fetchCalls()).toBe(1);
  });

  it('a profile that vanished from Windows is reported and rasdial is not run', async () => {
    const r = rig({ profileExists: false });
    const s = await r.mgr.connect('p1');
    expect(s).toMatchObject({ phase: 'error', reason: 'profile_missing' });
    expect(r.sys.connectCalls).toHaveLength(0);
  });

  it('unreadable stored credentials are an error and rasdial is not run', async () => {
    const r = rig({ credsOk: false });
    r.ips.push(ok(REAL));
    expect(await r.mgr.connect('p1')).toMatchObject({ phase: 'error', reason: 'key_store' });
    expect(r.sys.connectCalls).toHaveLength(0);
  });

  it('an unknown profile id is an error', async () => {
    const r = rig();
    expect(await r.mgr.connect('nope')).toMatchObject({ phase: 'error', reason: 'profile_missing' });
  });

  it('off Windows it never pretends', async () => {
    const r = rig();
    r.sys.supported = false;
    expect(await r.mgr.connect('p1')).toMatchObject({ phase: 'error', reason: 'not_windows' });
    expect(r.sys.connectCalls).toHaveLength(0);
  });

  it('an exception from the system layer becomes an error state', async () => {
    const r = rig();
    r.ips.push(ok(REAL));
    r.sys.connectOutcome = () => {
      throw new Error('PowerShell died');
    };
    expect(await r.mgr.connect('p1')).toMatchObject({ phase: 'error', reason: 'os_error', message: 'PowerShell died' });
  });

  it('user cancel while connecting ends disconnected with user_cancelled', async () => {
    const r = rig();
    r.ips.push(ok(REAL));
    let release!: () => void;
    r.sys.connectOutcome = () => new Promise((res) => (release = () => res({ ok: false, cancelled: true, failure: mapRasError(null, null) })));
    const p = r.mgr.connect('p1');
    await flush();
    expect(r.mgr.state().phase).toBe('connecting');
    r.mgr.cancel();
    release();
    const s = await p;
    expect(s).toMatchObject({ phase: 'disconnected', reason: 'user_cancelled' });
    expect(r.timers.pending()).toBe(0);
  });

  it('cancel during the baseline measurement stops before rasdial', async () => {
    const r = rig({}, {});
    let release!: (e: EchoResult) => void;
    const mgr = new VpnConnectionManager({
      system: r.sys,
      loadTarget: () => ({ id: 'p1', label: 'x', entry: ENTRY, server: 's', protocol: 'sstp', openCredentials: async () => ({ username: 'a', password: 'b' }) }),
      fetchIp: () => new Promise((res) => (release = res)),
      settings: { verifyIp: () => true, autoReconnect: () => true },
      timers: r.timers,
    });
    const p = mgr.connect('p1');
    await flush();
    mgr.cancel();
    release(ok(REAL));
    expect(await p).toMatchObject({ phase: 'disconnected', reason: 'user_cancelled' });
    expect(r.sys.connectCalls).toHaveLength(0);
  });

  it('only one operation at a time', async () => {
    const r = rig();
    r.ips.push(ok(REAL), ok(VPNIP));
    let release!: () => void;
    r.sys.connectOutcome = () => new Promise((res) => (release = () => res({ ok: true })));
    const p = r.mgr.connect('p1');
    await flush();
    await expect(r.mgr.connect('p1')).rejects.toBeInstanceOf(VpnBusyError);
    release();
    await p;
    await expect(r.mgr.connect('p1')).rejects.toBeInstanceOf(VpnBusyError); // already connected
  });
});

describe('disconnect', () => {
  it('disconnects, stops the monitor and returns to disconnected', async () => {
    const r = rig();
    r.ips.push(ok(REAL), ok(VPNIP));
    await r.mgr.connect('p1');
    expect(r.timers.pending()).toBe(1);
    const s = await r.mgr.disconnect();
    expect(s).toMatchObject({ phase: 'disconnected', reason: 'user_disconnected', publicIp: null, verification: null, connectedAt: null });
    expect(r.sys.disconnectCalls).toEqual([ENTRY]);
    expect(r.timers.pending()).toBe(0);
    await r.timers.advance(60_000);
    expect(r.mgr.state().phase).toBe('disconnected'); // no zombie monitor
  });

  it('if Windows still reports connected, that is an error, not a silent success', async () => {
    const r = rig();
    r.ips.push(ok(REAL), ok(VPNIP));
    await r.mgr.connect('p1');
    r.sys.keepConnectedOnDisconnect = true;
    r.sys.disconnectResult = { ok: false, error: 'Windows reported error 6 while disconnecting.' };
    const s = await r.mgr.disconnect();
    expect(s).toMatchObject({ phase: 'error', reason: 'os_error' });
  });

  it('disconnect while disconnected is a no-op', async () => {
    const r = rig();
    expect((await r.mgr.disconnect()).phase).toBe('disconnected');
    expect(r.sys.disconnectCalls).toHaveLength(0);
  });
});

describe('drops and bounded reconnect', () => {
  async function connected(over: Partial<Rig['opts']> = {}): Promise<Rig> {
    const r = rig(over);
    r.ips.push(ok(REAL), ok(VPNIP));
    await r.mgr.connect('p1');
    return r;
  }

  it('a drop is detected by polling and reconnected automatically', async () => {
    const r = await connected();
    r.sys.status.set(ENTRY, 'Disconnected'); // network unplugged, tunnel gone
    r.ips.push(ok(VPNIP)); // post-reconnect measurement
    await r.timers.advance(5000); // poll sees the drop
    expect(r.mgr.state()).toMatchObject({ phase: 'reconnecting', reason: 'dropped', reconnectAttempt: 1 });
    expect(r.mgr.state().message).toContain('attempt 1 of 3');
    await r.timers.advance(1000); // reconnect delay elapses -> rasdial succeeds
    expect(r.mgr.state()).toMatchObject({ phase: 'connected', reconnectAttempt: 0, reason: null, verification: 'verified' });
    expect(r.sys.connectCalls).toHaveLength(2);
    // the baseline from the first connect is reused (the real IP), the new tunnel IP differs
    expect(r.mgr.state().previousIp).toBe(REAL);
  });

  it('never loops forever: exactly three attempts, then an error with Reconnect available', async () => {
    const r = await connected();
    r.sys.connectOutcome = () => ({ ok: false, cancelled: false, failure: mapRasError(800, 'l2tp') });
    r.sys.status.set(ENTRY, 'Disconnected');
    await r.timers.advance(5000);
    await r.timers.advance(1000 + 2000 + 3000);
    expect(r.mgr.state()).toMatchObject({ phase: 'error', reason: 'dropped', reconnectAttempt: 0 });
    expect(r.mgr.state().message).toContain('could not be restored');
    expect(r.sys.connectCalls).toHaveLength(1 + 3);
    await r.timers.advance(10 * 60_000);
    expect(r.sys.connectCalls).toHaveLength(1 + 3); // still four: nothing keeps retrying
    expect(r.timers.pending()).toBe(0);
  });

  it('credential errors are not retried', async () => {
    const r = await connected();
    r.sys.connectOutcome = () => ({ ok: false, cancelled: false, failure: mapRasError(691, 'l2tp') });
    r.sys.status.set(ENTRY, 'Disconnected');
    await r.timers.advance(5000);
    await r.timers.advance(10_000);
    expect(r.mgr.state()).toMatchObject({ phase: 'error', reason: 'dropped', rasError: 691 });
    expect(r.sys.connectCalls).toHaveLength(2);
  });

  it('with auto-reconnect off the drop is an error immediately and "Reconnect" works', async () => {
    const r = await connected({ auto: false });
    r.sys.status.set(ENTRY, 'Disconnected');
    await r.timers.advance(5000);
    expect(r.mgr.state()).toMatchObject({ phase: 'error', reason: 'dropped' });
    expect(r.sys.connectCalls).toHaveLength(1);
    r.ips.push(ok(REAL), ok(VPNIP));
    const s = await r.mgr.reconnect();
    expect(s.phase).toBe('connected');
  });

  it('the user can cancel an automatic reconnect', async () => {
    const r = await connected();
    r.sys.status.set(ENTRY, 'Disconnected');
    await r.timers.advance(5000);
    expect(r.mgr.state().phase).toBe('reconnecting');
    r.mgr.cancel();
    await flush();
    expect(r.mgr.state()).toMatchObject({ phase: 'disconnected', reason: 'user_cancelled' });
    await r.timers.advance(60_000);
    expect(r.sys.connectCalls).toHaveLength(1);
  });

  it('Windows re-establishing by itself shows as reconnecting, then connected again', async () => {
    const r = await connected();
    r.sys.status.set(ENTRY, 'Connecting');
    await r.timers.advance(5000);
    expect(r.mgr.state()).toMatchObject({ phase: 'reconnecting', reconnectAttempt: 0 });
    r.sys.status.set(ENTRY, 'Connected');
    await r.timers.advance(5000);
    expect(r.mgr.state().phase).toBe('connected');
    expect(r.sys.connectCalls).toHaveLength(1);
  });

  it('a PowerShell hiccup while polling is not a drop', async () => {
    const r = await connected();
    const real = r.sys.getConnection.bind(r.sys);
    r.sys.getConnection = async () => {
      throw new Error('hiccup');
    };
    await r.timers.advance(5000 + 10_000);
    expect(r.mgr.state().phase).toBe('connected');
    r.sys.getConnection = real;
    await r.timers.advance(60_000);
    expect(r.mgr.state().phase).toBe('connected');
    expect(r.sys.connectCalls).toHaveLength(1);
  });
});

describe('adopting an existing tunnel at startup', () => {
  it('shows a connected DevBrowser profile as connected but never as verified', async () => {
    const r = rig();
    r.sys.status.set(ENTRY, 'Connected');
    await r.mgr.adoptExisting();
    expect(r.mgr.state()).toMatchObject({ phase: 'connected', verification: 'no-baseline', connectedAt: null, profileId: 'p1' });
    expect(r.timers.pending()).toBe(1);
    r.mgr.dispose();
  });
  it('ignores disconnected or unknown profiles and unsupported systems', async () => {
    const r = rig();
    await r.mgr.adoptExisting();
    expect(r.mgr.state().phase).toBe('disconnected');
    r.sys.status.set(ENTRY, 'Connected');
    r.sys.supported = false;
    await r.mgr.adoptExisting();
    expect(r.mgr.state().phase).toBe('disconnected');
  });
});

describe('VpnStatusMonitor', () => {
  it('backs off after failed polls and resets after a good one; unknown status is reported only after three failures', async () => {
    const t = new FakeTimers();
    let mode: 'ok' | 'fail' = 'fail';
    const seen: (string | null)[] = [];
    const m = new VpnStatusMonitor({
      poll: async () => {
        if (mode === 'fail') throw new Error('x');
        return 'connected';
      },
      onStatus: (s) => seen.push(s),
      intervalMs: 1000,
      maxIntervalMs: 8000,
      timers: t,
    });
    m.start();
    expect(m.nextDelay()).toBe(1000);
    await t.advance(1000);
    expect(m.nextDelay()).toBe(2000);
    await t.advance(2000);
    expect(m.nextDelay()).toBe(4000);
    expect(seen).toEqual([]);
    await t.advance(4000);
    expect(seen).toEqual([null]);
    expect(m.nextDelay()).toBe(8000);
    await t.advance(8000);
    expect(m.nextDelay()).toBe(8000); // capped
    mode = 'ok';
    await t.advance(8000);
    expect(seen.at(-1)).toBe('connected');
    expect(m.nextDelay()).toBe(1000);
    m.stop();
    expect(t.pending()).toBe(0);
  });
});
