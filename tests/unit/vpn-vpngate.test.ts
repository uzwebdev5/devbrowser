import { describe, expect, it } from 'vitest';
import { VPN_LIMITS } from '../../shared/vpn/types';
import { VpnGateProvider, VPNGATE_LIMITATIONS, VPNGATE_LIST_URL, VPNGATE_PUBLIC_CREDENTIALS, makeFetchText, parseVpnGateCsv, splitCsvLine } from '../../electron/main/vpn/vpngate-provider';

/**
 * Test data in the documented VPN Gate CSV layout (header line starts with '#', first line '*vpn_servers', last '*').
 * The values are made up for the tests; no real server is implied.
 */
const HEADER = '#HostName,IP,Score,Ping,Speed,CountryLong,CountryShort,NumVpnSessions,Uptime,TotalUsers,TotalTraffic,LogType,Operator,Message,OpenVPN_ConfigData_Base64';
const row = (o: Partial<Record<string, string>> = {}): string => {
  const f = { host: 'vpn100200300', ip: '203.0.113.7', score: '1234567', ping: '12', speed: '98765432', cl: 'Japan', cs: 'JP', sess: '40', up: '864000000', users: '9001', traffic: '123456789', log: '2weeks', op: 'Volunteer', msg: '', ovpn: 'AAAA', ...o };
  return [f.host, f.ip, f.score, f.ping, f.speed, f.cl, f.cs, f.sess, f.up, f.users, f.traffic, f.log, f.op, f.msg, f.ovpn].join(',');
};
const csv = (...rows: string[]): string => ['*vpn_servers', HEADER, ...rows, '*'].join('\r\n');

describe('VPN Gate CSV parsing', () => {
  it('parses a good row into validated fields', () => {
    const r = parseVpnGateCsv(csv(row()));
    expect(r.skipped).toBe(0);
    expect(r.servers).toHaveLength(1);
    expect(r.servers[0]).toMatchObject({ id: '203.0.113.7', hostName: 'vpn100200300', ip: '203.0.113.7', country: 'Japan', countryCode: 'JP', score: 1234567, pingMs: 12, speedMbps: 98.8, sessions: 40, uptimeDays: 10, totalUsers: 9001, logPolicy: '2weeks', sstpHost: 'vpn100200300.opengw.net', l2tp: true, sstp: true });
  });

  it('sorts best score first and keeps rows with missing optional numbers', () => {
    const r = parseVpnGateCsv(csv(row({ ip: '203.0.113.1', score: '10' }), row({ ip: '203.0.113.2', score: '500', ping: '-', speed: '' })));
    expect(r.servers.map((s) => s.ip)).toEqual(['203.0.113.2', '203.0.113.1']);
    expect(r.servers[0]).toMatchObject({ pingMs: null, speedMbps: null });
  });

  it('drops junk rows and counts them', () => {
    const r = parseVpnGateCsv(
      csv(
        row({ ip: '203.0.113.1' }),
        'garbage line without commas',
        row({ ip: 'not-an-ip' }),
        row({ ip: '300.1.1.1' }),
        row({ ip: '127.0.0.1' }),
        row({ ip: '203.0.113.2', host: 'bad host; calc' }),
        row({ ip: '203.0.113.3', host: '' }),
        row({ ip: '203.0.113.4', cs: 'JPN' }),
        row({ ip: '203.0.113.5', cl: '' }),
        row({ ip: '203.0.113.6', score: 'abc' }),
        row({ ip: '203.0.113.1' }), // duplicate
        '',
        ',,,,,',
      ),
    );
    expect(r.servers.map((s) => s.ip)).toEqual(['203.0.113.1']);
    expect(r.skipped).toBe(11);
  });

  it('neutralises markup and control characters in text that is displayed', () => {
    const r = parseVpnGateCsv(csv(row({ cl: 'Evil<script>alert(1)</script>\u0007', log: '`$(rm -rf)`\\' })));
    const s = r.servers[0]!;
    expect(s.country).not.toMatch(/[<>"\u0007]/);
    expect(s.logPolicy).not.toMatch(/[`$\\]/);
    expect(s.country.length).toBeLessThanOrEqual(64);
  });

  it('handles quoted fields with commas and escaped quotes', () => {
    expect(splitCsvLine('a,"b,c","d""e",')).toEqual(['a', 'b,c', 'd"e', '']);
    const r = parseVpnGateCsv(csv(row({ cl: '"Korea, Republic of"' })));
    expect(r.servers[0]?.country).toBe('Korea, Republic of');
  });

  it('ignores rows before the header, tolerates a reordered header and unknown columns', () => {
    expect(parseVpnGateCsv(`${row()}\n${HEADER}\n`).servers).toHaveLength(0);
    const reordered = '#IP,HostName,CountryShort,CountryLong,Score,Extra\n203.0.113.9,vpn1,DE,Germany,77,whatever\n';
    const r = parseVpnGateCsv(reordered);
    expect(r.servers[0]).toMatchObject({ ip: '203.0.113.9', countryCode: 'DE', country: 'Germany', score: 77, pingMs: null });
  });

  it('caps the number of servers', () => {
    const rows = Array.from({ length: 50 }, (_, i) => row({ ip: `203.0.113.${i + 1}`, host: `vpn${i}` }));
    const r = parseVpnGateCsv(csv(...rows), 10);
    expect(r.servers).toHaveLength(10);
    expect(r.skipped).toBe(40);
  });

  it('survives binary noise and empty input', () => {
    expect(parseVpnGateCsv('').servers).toEqual([]);
    expect(parseVpnGateCsv('\u0000\u0001\u0002,,,\n#,,\n\ufffd\ufffd').servers).toEqual([]);
  });
});

describe('VPN Gate provider', () => {
  const okText = csv(row());
  it('uses HTTPS only and documents its limits', () => {
    expect(VPNGATE_LIST_URL.startsWith('https://')).toBe(true);
    expect(VPNGATE_LIMITATIONS.join(' ')).toMatch(/volunteers/);
    expect(VPNGATE_LIMITATIONS.join(' ')).toMatch(/Logging policies vary/);
    expect(VPNGATE_PUBLIC_CREDENTIALS).toEqual({ username: 'vpn', password: 'vpn', psk: 'vpn' });
  });

  it('downloads once and serves the cache until it expires or a refresh is requested', async () => {
    let calls = 0;
    let now = 1_000;
    const p = new VpnGateProvider({ fetchText: async () => (calls++, okText), now: () => now, cacheMs: 60_000 });
    const a = await p.listServers({ refresh: false });
    expect(a.error).toBeNull();
    expect(a.servers).toHaveLength(1);
    await p.listServers({ refresh: false });
    expect(calls).toBe(1);
    now += 61_000;
    await p.listServers({ refresh: false });
    expect(calls).toBe(2);
    await p.listServers({ refresh: true });
    expect(calls).toBe(3);
    expect(p.find('203.0.113.7')?.hostName).toBe('vpn100200300');
    expect(p.find('1.1.1.1')).toBeUndefined();
  });

  it('a failed download reports the error, keeps the last good list and never invents servers', async () => {
    let fail = false;
    const p = new VpnGateProvider({ fetchText: async () => { if (fail) throw new Error('HTTP 503'); return okText; } });
    await p.listServers({ refresh: false });
    fail = true;
    const r = await p.listServers({ refresh: true });
    expect(r.error).toBe('HTTP 503');
    expect(r.servers).toHaveLength(1);
    const fresh = new VpnGateProvider({ fetchText: async () => { throw new Error('offline'); } });
    expect(await fresh.listServers({ refresh: true })).toMatchObject({ servers: [], error: 'offline', fetchedAt: null });
  });

  it('a list without any usable row is an error, not an empty success', async () => {
    const p = new VpnGateProvider({ fetchText: async () => csv('junk', 'more junk') });
    const r = await p.listServers({ refresh: true });
    expect(r.servers).toEqual([]);
    expect(r.error).toMatch(/no usable servers/);
  });
});

describe('server list download limits', () => {
  const resp = (body: string | Uint8Array, headers: Record<string, string> = {}, status = 200): Response => new Response(body as BodyInit, { status, headers });
  const fetchOf = (r: () => Response) => makeFetchText(async () => r());
  const sig = new AbortController().signal;

  it('refuses non-HTTPS addresses', async () => {
    await expect(fetchOf(() => resp('x'))('http://www.vpngate.net/api/iphone/', { signal: sig, maxBytes: 100 })).rejects.toThrow('non-HTTPS');
  });
  it('enforces the size cap while streaming and by content-length', async () => {
    await expect(fetchOf(() => resp('x'.repeat(5000)))('https://a.test/', { signal: sig, maxBytes: 1000 })).rejects.toThrow('larger');
    await expect(fetchOf(() => resp('x', { 'content-length': '999999' }))('https://a.test/', { signal: sig, maxBytes: 1000 })).rejects.toThrow('larger');
    await expect(fetchOf(() => resp('hello'))('https://a.test/', { signal: sig, maxBytes: 1000 })).resolves.toBe('hello');
    expect(VPN_LIMITS.maxServerListBytes).toBeGreaterThan(1_000_000);
  });
  it('turns HTTP errors into errors and tolerates invalid UTF-8', async () => {
    await expect(fetchOf(() => resp('no', {}, 503))('https://a.test/', { signal: sig, maxBytes: 1000 })).rejects.toThrow('HTTP 503');
    await expect(fetchOf(() => resp(new Uint8Array([0xff, 0xfe, 0x41])))('https://a.test/', { signal: sig, maxBytes: 1000 })).resolves.toContain('A');
  });
});
