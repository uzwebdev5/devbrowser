import { beforeEach, describe, expect, it } from 'vitest';
import { createRepositories, openMemoryDatabase, type Db, type Repositories } from '../../database';
import { KeyStoreUnavailableError, SecretBox } from '../../electron/main/ai/key-store';
import { EphemeralTestProtector } from '../../electron/main/ai/test-protector';
import { SettingsService } from '../../electron/main/settings/settings-service';
import { VpnService, VpnUserError } from '../../electron/main/vpn/vpn-service';
import type { KeyProtector } from '../../electron/main/vault/vault-service';
import { accessFor } from '../../shared/ipc/channels';
import { invokeSchemas } from '../../shared/ipc/contract';
import { FakeSystem, FakeTimers, conn } from '../helpers/vpn-fakes';

const HEADER = '#HostName,IP,Score,Ping,Speed,CountryLong,CountryShort,NumVpnSessions,Uptime,TotalUsers,TotalTraffic,LogType,Operator,Message,OpenVPN_ConfigData_Base64';
const LIST = ['*vpn_servers', HEADER, 'vpn100200300,203.0.113.7,1000,10,50000000,Japan,JP,3,86400000,5,6,2weeks,Op,,AA', '*'].join('\n');
const PW = 'Sentinel-Password-9f3a!';
const PSK = 'Sentinel-PSK-77c1';
const ENTRY_RE = /^DevBrowser - [a-z0-9]{12}$/;

class Plain implements KeyProtector {
  constructor(public ok: boolean) {}
  available() {
    return this.ok;
  }
  protect(p: Buffer): Buffer {
    return Buffer.from(p);
  }
  unprotect(c: Buffer): Buffer {
    return Buffer.from(c);
  }
}

interface Env {
  db: Db;
  repos: Repositories;
  settings: SettingsService;
  sys: FakeSystem;
  svc: VpnService;
}

function make(protector: KeyProtector = new EphemeralTestProtector(), echo: (url: string) => Response = () => new Response('{"ip":"203.0.113.50"}')): Env {
  const db = openMemoryDatabase();
  const repos = createRepositories(db);
  const settings = new SettingsService(repos.settings);
  const sys = new FakeSystem();
  const svc = new VpnService({
    repo: repos.vpn,
    settings,
    box: new SecretBox(protector),
    fetch: async (url) => echo(String(url)),
    system: sys,
    fetchText: async () => LIST,
    timers: new FakeTimers(),
    manager: { verifyRetryDelaysMs: [], reconnectDelaysMs: [1, 1, 1] },
  });
  return { db, repos, settings, sys, svc };
}

const custom = (over: Record<string, unknown> = {}) => ({ source: 'custom' as const, label: 'Office', server: 'vpn.office.example', protocol: 'l2tp' as const, auth: 'mschapv2' as const, username: 'alice', password: PW, psk: PSK, ...over });

describe('VpnService: profile creation', () => {
  let e: Env;
  beforeEach(() => {
    e = make();
  });

  it('needs explicit confirmation the first time, and nothing is created without it', async () => {
    await expect(e.svc.createProfile(custom(), false)).rejects.toMatchObject({ code: 'confirmation' });
    expect(e.sys.created).toHaveLength(0);
    expect(e.repos.vpn.list()).toHaveLength(0);
    const p = await e.svc.createProfile(custom(), true);
    expect(p.systemEntryName).toMatch(ENTRY_RE);
    expect(e.svc.systemConfirmed()).toBe(true);
    // afterwards the remembered consent is enough
    await e.svc.createProfile(custom({ label: 'Second' }), false);
    expect(e.sys.created).toHaveLength(2);
  });

  it('creates a Windows profile with a generated DevBrowser name and passes the PSK only to the adapter', async () => {
    const p = await e.svc.createProfile(custom(), true);
    expect(e.sys.created[0]).toMatchObject({ name: p.systemEntryName, server: 'vpn.office.example', protocol: 'l2tp', auth: 'mschapv2', psk: PSK });
    expect(p).toMatchObject({ label: 'Office', source: 'custom', protocol: 'l2tp', hasCredentials: true, presentInWindows: true });
    expect(JSON.stringify(p)).not.toContain(PW);
    expect(JSON.stringify(p)).not.toContain(PSK);
    expect(JSON.stringify(await e.svc.overview())).not.toContain(PW);
  });

  it('credentials are stored as ciphertext only (database and WAL-style raw scan)', async () => {
    await e.svc.createProfile(custom(), true);
    const dump = JSON.stringify(e.db.prepare('SELECT * FROM vpn_profiles').all());
    for (const secret of [PW, PSK, 'alice']) expect(dump).not.toContain(secret);
    expect(Buffer.from(e.db.serialize()).includes(Buffer.from(PW))).toBe(false);
    expect(Buffer.from(e.db.serialize()).includes(Buffer.from(PSK))).toBe(false);
    const row = e.repos.vpn.list()[0]!;
    expect(Buffer.isBuffer(row.usernameEnc) && Buffer.isBuffer(row.secretEnc)).toBe(true);
  });

  it('refuses to store anything when the OS key store is unavailable, and touches nothing', async () => {
    const x = make(new Plain(false));
    await expect(x.svc.createProfile(custom(), true)).rejects.toBeInstanceOf(KeyStoreUnavailableError);
    expect(x.sys.created).toHaveLength(0);
    expect(x.repos.vpn.list()).toHaveLength(0);
  });

  it('the same sealing path is used for VPN Gate public credentials', async () => {
    const x = make(new Plain(false));
    await x.svc.listServers(true);
    await expect(x.svc.createProfile({ source: 'vpngate', serverId: '203.0.113.7', protocol: 'l2tp' }, true)).rejects.toBeInstanceOf(KeyStoreUnavailableError);
    expect(x.repos.vpn.list()).toHaveLength(0);
  });

  it('VPN Gate profiles: L2TP uses the IP and the public PSK, SSTP uses the opengw.net name without a PSK', async () => {
    await e.svc.listServers(true);
    const a = await e.svc.createProfile({ source: 'vpngate', serverId: '203.0.113.7', protocol: 'l2tp' }, true);
    const b = await e.svc.createProfile({ source: 'vpngate', serverId: '203.0.113.7', protocol: 'sstp' }, true);
    expect(e.sys.created[0]).toMatchObject({ server: '203.0.113.7', protocol: 'l2tp', psk: 'vpn' });
    expect(e.sys.created[1]).toMatchObject({ server: 'vpn100200300.opengw.net', protocol: 'sstp' });
    expect(e.sys.created[1]!.psk).toBeUndefined();
    expect(a.label).toBe('VPN Gate - JP - 203.0.113.7 - L2TP/IPsec');
    expect(b.country).toBe('Japan');
  });

  it('VPN Gate profiles only come from the downloaded list, never from raw client input', async () => {
    await expect(e.svc.createProfile({ source: 'vpngate', serverId: '203.0.113.7', protocol: 'l2tp' }, true)).rejects.toMatchObject({ code: 'not_found' });
    await e.svc.listServers(true);
    await expect(e.svc.createProfile({ source: 'vpngate', serverId: '8.8.8.8', protocol: 'l2tp' }, true)).rejects.toBeInstanceOf(VpnUserError);
    expect(e.sys.created).toHaveLength(0);
  });

  it('rejects hostile custom input before Windows is touched', async () => {
    const bad = [custom({ server: 'a.com"; calc.exe; "' }), custom({ server: '$(whoami)' }), custom({ username: 'a"b' }), custom({ username: '/x' }), custom({ password: 'p"w' }), custom({ psk: 'k\nx' }), custom({ label: '' }), custom({ protocol: 'sstp', psk: 'x' }), custom({ protocol: 'pptp' }), custom({ auth: 'eap' })];
    for (const b of bad) await expect(e.svc.createProfile(b as never, true), JSON.stringify(b)).rejects.toBeInstanceOf(VpnUserError);
    expect(e.sys.created).toHaveLength(0);
    expect(e.repos.vpn.list()).toHaveLength(0);
  });

  it('refuses a duplicate name and does not create a second Windows profile', async () => {
    await e.svc.createProfile(custom(), true);
    await expect(e.svc.createProfile(custom(), true)).rejects.toThrow('already exists');
    expect(e.sys.created).toHaveLength(1);
  });

  it('a Windows failure leaves no database row', async () => {
    e.sys.failCreate = 'Access is denied';
    await expect(e.svc.createProfile(custom(), true)).rejects.toThrow('Access is denied');
    expect(e.repos.vpn.list()).toHaveLength(0);
    expect(e.svc.systemConfirmed()).toBe(false);
  });
});

describe('VpnService: IKEv2 authentication', () => {
  it('accepts EAP for IKEv2 and rejects password protocols for it', async () => {
    const e = make();
    await e.svc.createProfile(custom({ protocol: 'ikev2', auth: 'eap', psk: undefined }), true);
    expect(e.sys.created[0]).toMatchObject({ protocol: 'ikev2', auth: 'eap' });
    await expect(e.svc.createProfile(custom({ label: 'B', protocol: 'ikev2', auth: 'mschapv2', psk: undefined }), true)).rejects.toBeInstanceOf(VpnUserError);
    await expect(e.svc.createProfile(custom({ label: 'C', protocol: 'sstp', auth: 'eap', psk: undefined }), true)).rejects.toBeInstanceOf(VpnUserError);
    expect(e.sys.created).toHaveLength(1);
  });
});

describe('VpnService: deleting and cleanup', () => {
  let e: Env;
  beforeEach(() => {
    e = make();
  });

  it('deleting removes exactly the DevBrowser profile from Windows and from the database', async () => {
    e.sys.profiles.set('Work VPN', conn('Work VPN as seen by a bug'));
    const p = await e.svc.createProfile(custom(), true);
    await e.svc.deleteProfile(p.id);
    expect(e.sys.removed).toEqual([p.systemEntryName]);
    expect(e.repos.vpn.list()).toHaveLength(0);
    expect(e.sys.profiles.has('Work VPN')).toBe(true);
  });

  it('a database row pointing at a non-DevBrowser Windows profile is never passed to the remover', async () => {
    const row = e.repos.vpn.create({ name: 'Tampered', source: 'custom', serverAddress: 'a.com', protocol: 'sstp', usernameEnc: null, secretEnc: null, config: { auth: 'mschapv2' }, systemEntryName: 'Company VPN' });
    await expect(e.svc.deleteProfile(row.id)).rejects.toBeInstanceOf(VpnUserError);
    expect(e.sys.removed).toEqual([]);
    expect(e.repos.vpn.get(row.id)).toBeDefined();
  });

  it('if Windows cannot remove the profile it stays listed so the user can retry', async () => {
    const p = await e.svc.createProfile(custom(), true);
    e.sys.failRemove = 'The profile is in use';
    await expect(e.svc.deleteProfile(p.id)).rejects.toThrow('in use');
    expect(e.repos.vpn.list()).toHaveLength(1);
    e.sys.failRemove = null;
    await e.svc.deleteProfile(p.id);
    expect(e.repos.vpn.list()).toHaveLength(0);
  });

  it('deleting the connected profile disconnects first', async () => {
    const p = await e.svc.createProfile(custom(), true);
    await e.svc.connect(p.id);
    expect(e.svc.state().phase).toBe('connected');
    await e.svc.deleteProfile(p.id);
    expect(e.sys.disconnectCalls).toEqual([p.systemEntryName]);
    expect(e.sys.removed).toEqual([p.systemEntryName]);
    expect(e.svc.state().phase).toBe('disconnected');
    e.svc.dispose();
  });

  it('orphans (DevBrowser-named, no record) are listed and removable; foreign names are refused', async () => {
    const p = await e.svc.createProfile(custom(), true);
    e.sys.profiles.set('DevBrowser - aaaaaaaaaaaa', conn('DevBrowser - aaaaaaaaaaaa'));
    const o = await e.svc.overview();
    expect(o.orphans).toEqual(['DevBrowser - aaaaaaaaaaaa']);
    await expect(e.svc.removeOrphan('Work VPN')).rejects.toBeInstanceOf(VpnUserError);
    await expect(e.svc.removeOrphan(p.systemEntryName)).rejects.toBeInstanceOf(VpnUserError); // has a record
    await e.svc.removeOrphan('DevBrowser - aaaaaaaaaaaa');
    expect(e.sys.removed).toEqual(['DevBrowser - aaaaaaaaaaaa']);
  });

  it('reports a profile the user removed in Windows as missing', async () => {
    const p = await e.svc.createProfile(custom(), true);
    e.sys.profiles.delete(p.systemEntryName);
    expect((await e.svc.overview()).profiles[0]?.presentInWindows).toBe(false);
  });
});

describe('VpnService: connecting', () => {
  it('connects with the decrypted credentials and verifies through the configured echo endpoint', async () => {
    const urls: string[] = [];
    let n = 0;
    const e = make(new EphemeralTestProtector(), (u) => {
      urls.push(u);
      return new Response(JSON.stringify({ ip: n++ === 0 ? '198.51.100.1' : '203.0.113.2' }));
    });
    e.settings.set('vpn.ip_echo_url', 'https://echo.example/ip');
    const p = await e.svc.createProfile(custom(), true);
    const s = await e.svc.connect(p.id);
    expect(e.sys.connectCalls[0]).toMatchObject({ username: 'alice', password: PW, entry: p.systemEntryName });
    expect(s).toMatchObject({ phase: 'connected', verification: 'verified', previousIp: '198.51.100.1', publicIp: '203.0.113.2' });
    expect(new Set(urls)).toEqual(new Set(['https://echo.example/ip']));
    expect(e.repos.vpn.get(p.id)?.lastConnectedAt).not.toBeNull();
    e.svc.dispose();
  });

  it('the IP check can be turned off: no request is made', async () => {
    let calls = 0;
    const e = make(new EphemeralTestProtector(), () => (calls++, new Response('{"ip":"1.1.1.1"}')));
    e.svc.setSettings({ verifyIp: false });
    const p = await e.svc.createProfile(custom(), true);
    expect(await e.svc.connect(p.id)).toMatchObject({ phase: 'connected', verification: 'disabled' });
    expect(calls).toBe(0);
    e.svc.dispose();
  });

  it('off Windows everything refuses instead of pretending', async () => {
    const e = make();
    e.sys.supported = false;
    const o = await e.svc.overview();
    expect(o.supported).toBe(false);
    await expect(e.svc.createProfile(custom(), true)).rejects.toMatchObject({ code: 'unsupported' });
    await expect(e.svc.connect('x')).rejects.toMatchObject({ code: 'unsupported' });
    await expect(e.svc.listServers(true)).rejects.toMatchObject({ code: 'unsupported' });
    expect(e.sys.created).toHaveLength(0);
    expect(e.sys.connectCalls).toHaveLength(0);
  });
});

describe('VpnService: settings and IPC contract', () => {
  it('the IP echo endpoint must be https', () => {
    const e = make();
    expect(e.svc.settingsDto()).toMatchObject({ verifyIp: true, ipEchoUrl: 'https://api.ipify.org?format=json', autoReconnect: true, systemConfirmed: false });
    expect(() => e.svc.setSettings({ ipEchoUrl: 'http://api.ipify.org' })).toThrow(VpnUserError);
    expect(() => e.svc.setSettings({ ipEchoUrl: 'https://user:pw@api.ipify.org' })).toThrow(VpnUserError);
    expect(e.svc.setSettings({ ipEchoUrl: 'https://icanhazip.com' }).ipEchoUrl).toBe('https://icanhazip.com/');
  });

  it('VPN channels: settings page only (and two chrome channels), strict payloads', () => {
    for (const c of ['vpn:get', 'vpn:listServers', 'vpn:createProfile', 'vpn:deleteProfile', 'vpn:removeOrphan', 'vpn:connect', 'vpn:disconnect', 'vpn:cancel', 'vpn:reconnect', 'vpn:setSettings'] as const)
      expect(accessFor(c)).toEqual({ kind: 'page', hosts: ['settings'] });
    expect(accessFor('vpn:chromeGet')).toEqual({ kind: 'chrome' });
    expect(accessFor('vpn:togglePanel')).toEqual({ kind: 'chrome' });
    expect(invokeSchemas['vpn:connect'].safeParse({ id: 'x', extra: 1 }).success).toBe(false);
    expect(invokeSchemas['vpn:createProfile'].safeParse({ source: 'custom', label: 'a', server: 'a.com', protocol: 'sstp', auth: 'pap', username: 'u', password: 'p' }).success).toBe(true);
    expect(invokeSchemas['vpn:createProfile'].safeParse({ source: 'custom', label: 'a', server: 'a.com', protocol: 'pptp', auth: 'pap', username: 'u', password: 'p' }).success).toBe(false);
    expect(invokeSchemas['vpn:createProfile'].safeParse({ source: 'vpngate', serverId: '203.0.113.7', protocol: 'ikev2' }).success).toBe(false);
    expect(invokeSchemas['vpn:createProfile'].safeParse({ source: 'vpngate', serverId: '203.0.113.7', protocol: 'sstp', confirmed: true }).success).toBe(false);
    expect(invokeSchemas['panel:action'].safeParse({ type: 'vpn-connect', profileId: 'x' }).success).toBe(true);
    expect(invokeSchemas['panel:action'].safeParse({ type: 'vpn-connect', profileId: 'x', password: 'y' }).success).toBe(false);
  });
});
