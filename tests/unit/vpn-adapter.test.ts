import { describe, expect, it } from 'vitest';
import { WindowsRasAdapter, VpnSystemError } from '../../electron/main/vpn/windows-ras-adapter';
import { FakeRunner, conn, psErr, psOk } from '../helpers/vpn-fakes';

const NAME = 'DevBrowser - 0123456789ab';
const make = (r: FakeRunner, platform: NodeJS.Platform = 'win32') => new WindowsRasAdapter({ runner: r, platform, systemRoot: 'C:\\Windows' });
const isRasdial = (f: string): boolean => f.endsWith('rasdial.exe');

describe('WindowsRasAdapter: profiles', () => {
  it('creates a profile through PowerShell with the JSON on stdin only', async () => {
    const r = new FakeRunner(() => psOk(conn(NAME)));
    await make(r).createProfile({ name: NAME, server: 'vpn.example.org', protocol: 'l2tp', auth: 'mschapv2', psk: 'secret-psk' });
    expect(r.calls).toHaveLength(1);
    const c = r.calls[0]!;
    expect(c.file.endsWith('powershell.exe')).toBe(true);
    expect(c.args.join(' ')).not.toContain('secret-psk');
    expect(JSON.parse(c.opts.stdin as string)).toMatchObject({ op: 'add', name: NAME, psk: 'secret-psk' });
  });

  it('refuses malicious input without starting any process', async () => {
    const r = new FakeRunner();
    const a = make(r);
    await expect(a.createProfile({ name: NAME, server: 'x.com"; calc; "', protocol: 'sstp', auth: 'mschapv2' })).rejects.toBeInstanceOf(VpnSystemError);
    await expect(a.createProfile({ name: 'Other VPN', server: 'x.com', protocol: 'sstp', auth: 'mschapv2' })).rejects.toBeInstanceOf(VpnSystemError);
    await expect(a.removeProfile('Work VPN')).rejects.toBeInstanceOf(VpnSystemError);
    await expect(a.getConnection('Work VPN')).rejects.toBeInstanceOf(VpnSystemError);
    expect(await a.disconnect('Work VPN')).toMatchObject({ ok: false });
    expect(r.calls).toHaveLength(0);
  });

  it('removeProfile removes only DevBrowser-named profiles and reports whether one existed', async () => {
    const r = new FakeRunner(() => psOk({ removed: true }));
    expect(await make(r).removeProfile(NAME)).toBe(true);
    expect(JSON.parse(r.calls[0]!.opts.stdin as string)).toEqual({ op: 'remove', name: NAME });
    const r2 = new FakeRunner(() => psOk({ removed: false }));
    expect(await make(r2).removeProfile(NAME)).toBe(false);
  });

  it('lists only managed profiles even if PowerShell returned others, and copes with a single object', async () => {
    const r = new FakeRunner(() => psOk([conn(NAME, 'Connected'), conn('Work VPN')]));
    expect((await make(r).listManaged()).map((c) => c.name)).toEqual([NAME]);
    const r2 = new FakeRunner(() => psOk(conn(NAME)));
    expect(await make(r2).listManaged()).toHaveLength(1);
    const r3 = new FakeRunner(() => psOk([]));
    expect(await make(r3).listManaged()).toEqual([]);
  });

  it('getConnection returns null for a profile Windows does not have', async () => {
    const r = new FakeRunner(() => psOk(null));
    expect(await make(r).getConnection(NAME)).toBeNull();
  });

  it('PowerShell failures become errors with a readable message', async () => {
    await expect(make(new FakeRunner(() => psErr('Access is denied'))).removeProfile(NAME)).rejects.toThrow('Access is denied');
    await expect(make(new FakeRunner(() => ({ spawnError: 'ENOENT', code: null }))).listManaged()).rejects.toThrow('could not be started');
    await expect(make(new FakeRunner(() => ({ timedOut: true, code: null }))).listManaged()).rejects.toThrow('in time');
    await expect(make(new FakeRunner(() => ({ stdout: 'garbage' }))).listManaged()).rejects.toThrow();
  });

  it('off Windows nothing is run and everything reports "requires Windows"', async () => {
    const r = new FakeRunner();
    const a = make(r, 'linux');
    expect(a.supported).toBe(false);
    expect(await a.probe()).toEqual({ ok: false, error: 'DevVPN requires Windows.' });
    await expect(a.listManaged()).rejects.toThrow('requires Windows');
    await expect(a.connect(NAME, 'u', 'p', { protocol: 'sstp', timeoutMs: 1000 })).rejects.toThrow('requires Windows');
    expect(r.calls).toHaveLength(0);
  });
});

describe('WindowsRasAdapter: rasdial', () => {
  const opts = { protocol: 'l2tp' as const, timeoutMs: 5000 };

  it('connects with one argument per value, even for shell metacharacters in the password', async () => {
    const r = new FakeRunner(() => ({ code: 0, stdout: 'Successfully connected' }));
    const pw = 'p;|&$`\' x';
    expect(await make(r).connect(NAME, 'vpn', pw, opts)).toEqual({ ok: true });
    expect(r.calls[0]!.file.endsWith('rasdial.exe')).toBe(true);
    expect(r.calls[0]!.args).toEqual([NAME, 'vpn', pw]);
    expect(r.calls[0]!.opts.stdin).toBeUndefined();
  });

  it('maps the exit code: wrong credentials (691)', async () => {
    const out = await make(new FakeRunner(() => ({ code: 691, stdout: 'Remote Access error 691' }))).connect(NAME, 'vpn', 'bad', { protocol: 'sstp', timeoutMs: 1000 });
    expect(out).toMatchObject({ ok: false, cancelled: false, failure: { reason: 'bad_credentials', code: 691 } });
  });

  it('maps 809 on L2TP to the NAT explanation', async () => {
    const out = await make(new FakeRunner(() => ({ code: 809 }))).connect(NAME, 'vpn', 'vpn', opts);
    expect(out).toMatchObject({ ok: false, failure: { reason: 'nat_traversal', code: 809 } });
    if (!out.ok) expect(out.failure.hint).toContain('AssumeUDPEncapsulationContextOnSendRule');
  });

  it('falls back to the number in the output when the exit code is generic', async () => {
    const out = await make(new FakeRunner(() => ({ code: 1, stdout: 'Remote Access error 868 - name not resolved' }))).connect(NAME, 'vpn', 'vpn', opts);
    expect(out).toMatchObject({ ok: false, failure: { reason: 'dns_failed', code: 868 } });
  });

  it('an unknown failure is an honest generic error, never success', async () => {
    const out = await make(new FakeRunner(() => ({ code: 1, stdout: 'something odd' }))).connect(NAME, 'vpn', 'vpn', opts);
    expect(out).toMatchObject({ ok: false, failure: { reason: 'os_error' } });
  });

  it('timeout tears the attempt down and says so', async () => {
    const r = new FakeRunner((c) => (isRasdial(c.file) && c.args[1] !== '/disconnect' ? { timedOut: true, code: null } : { code: 0 }));
    const out = await make(r).connect(NAME, 'vpn', 'vpn', opts);
    expect(out).toMatchObject({ ok: false, cancelled: false, failure: { reason: 'timeout' } });
    expect(r.calls.at(-1)!.args).toEqual([NAME, '/disconnect']);
  });

  it('user cancel kills rasdial and disconnects what it started', async () => {
    const ctl = new AbortController();
    const r = new FakeRunner((c) => {
      if (c.args[1] === '/disconnect') return { code: 0 };
      ctl.abort();
      return { aborted: true, code: null };
    });
    const out = await make(r).connect(NAME, 'vpn', 'vpn', { ...opts, signal: ctl.signal });
    expect(out).toMatchObject({ ok: false, cancelled: true, failure: { reason: 'user_cancelled' } });
    expect(r.calls.at(-1)!.args).toEqual([NAME, '/disconnect']);
  });

  it('rasdial that cannot start is reported, not ignored', async () => {
    const out = await make(new FakeRunner(() => ({ spawnError: 'ENOENT', code: null }))).connect(NAME, 'vpn', 'vpn', opts);
    expect(out).toMatchObject({ ok: false, failure: { reason: 'os_error' } });
  });

  it('invalid credentials never reach the process', async () => {
    const r = new FakeRunner();
    const out = await make(r).connect(NAME, 'vpn', 'a"b', opts);
    expect(out.ok).toBe(false);
    expect(r.calls).toHaveLength(0);
  });

  it('disconnect reports a failing rasdial', async () => {
    expect(await make(new FakeRunner(() => ({ code: 0 }))).disconnect(NAME)).toEqual({ ok: true, error: null });
    expect(await make(new FakeRunner(() => ({ code: 6 }))).disconnect(NAME)).toMatchObject({ ok: false });
  });
});
