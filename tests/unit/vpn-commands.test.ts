import { describe, expect, it } from 'vitest';
import {
  POWERSHELL_SCRIPT,
  asciiJson,
  buildPsAdd,
  buildPsGet,
  buildPsRemove,
  buildRasdialConnect,
  buildRasdialDisconnect,
  encodePowerShell,
  normalizeStatus,
  parsePsOutput,
  systemExecutables,
  toPsConnection,
} from '../../electron/main/vpn/commands';
import { extractRasCode, mapRasError, NAT_HINT } from '../../electron/main/vpn/ras-errors';
import { isIPv4, isManagedEntryName, makeEntryName, validateEchoUrl, validateLabel, validateSecret, validateServerAddress, validateUsername } from '../../shared/vpn/validate';

const exe = systemExecutables('C:\\Windows');
const NAME = 'DevBrowser - 0123456789ab';

describe('validation: server addresses', () => {
  it('accepts host names and IPv4', () => {
    for (const ok of ['vpn.example.org', 'a', 'VPN-1.Example.COM', '219.100.37.12', 'vpn123456789.opengw.net']) expect(validateServerAddress(ok).ok, ok).toBe(true);
    expect(validateServerAddress('VPN.Example.ORG')).toEqual({ ok: true, value: 'vpn.example.org' });
  });
  it('rejects anything that could carry shell or PowerShell syntax', () => {
    const evil = [
      'a.com"; calc.exe; "',
      'a.com; Remove-Item -Recurse C:\\',
      'a.com`whoami',
      '$(whoami).evil.com',
      'a.com\nb.com',
      "a.com' -Force",
      'a b.com',
      'a.com|b',
      'a.com&b',
      '{x}.com',
      '..',
      '-bad.com',
      'bad-.com',
      'a..com',
      '',
      ' ',
      'x'.repeat(254),
      `${'a'.repeat(64)}.com`,
      '999.1.1.1',
      '1.2.3',
      '0.0.0.0',
      '127.0.0.1',
      '01.2.3.4',
      '::1',
      '[::1]',
      'http://a.com',
      'a.com/path',
      'a.com:443',
      'пример.рф',
    ];
    for (const e of evil) expect(validateServerAddress(e).ok, JSON.stringify(e)).toBe(false);
    // Surrounding whitespace is trimmed, never passed on.
    expect(validateServerAddress('a.com\r\n')).toEqual({ ok: true, value: 'a.com' });
    expect(isIPv4('1.2.3.4')).toBe(true);
    expect(isIPv4('1.2.3.256')).toBe(false);
  });
});

describe('validation: profile names', () => {
  it('only the fixed prefix plus a generated id is a managed name', () => {
    expect(isManagedEntryName(NAME)).toBe(true);
    expect(makeEntryName('abcdef012345')).toBe('DevBrowser - abcdef012345');
    for (const bad of ['Work VPN', 'devbrowser - 0123456789ab', 'DevBrowser - ', 'DevBrowser - short', 'DevBrowser - 0123456789AB', 'DevBrowser - 0123456789ab; calc', 'DevBrowser - 0123456789ab"', 'DevBrowser - ../../x1234567', 'DevBrowser - 0123456789ab\n', ' DevBrowser - 0123456789ab', 'DevBrowser - $(x)12345678', `DevBrowser - ${'a'.repeat(33)}`, 'DevBrowser-0123456789ab'])
      expect(isManagedEntryName(bad), JSON.stringify(bad)).toBe(false);
    expect(() => makeEntryName('Bad Suffix')).toThrow();
    expect(() => makeEntryName('x;y')).toThrow();
  });
});

describe('validation: credentials and urls', () => {
  it('user names: no quotes, control characters or leading switch characters', () => {
    expect(validateUsername('vpn').ok).toBe(true);
    expect(validateUsername('DOMAIN\\user.name@corp').ok).toBe(true);
    for (const bad of ['', 'a"b', 'a\nb', ' lead', 'trail ', '/user', '-user', 'x'.repeat(129), 'a\u0000b']) expect(validateUsername(bad).ok, JSON.stringify(bad)).toBe(false);
  });
  it('passwords keep special characters unchanged but refuse what cannot travel in argv', () => {
    for (const ok of ['p@ss w0rd;|&$`\'<>%!^(){}', '  spaced  ', 'back\\slash', 'ünïcode-密码']) {
      const r = validateSecret(ok, 'password');
      expect(r).toEqual({ ok: true, value: ok });
    }
    for (const bad of ['', 'say "hi"', 'new\nline', 'nul\u0000', '/disconnect', 'x'.repeat(257)]) expect(validateSecret(bad, 'password').ok, JSON.stringify(bad)).toBe(false);
  });
  it('labels and echo urls', () => {
    expect(validateLabel('  Home  ')).toEqual({ ok: true, value: 'Home' });
    expect(validateLabel('a\nb').ok).toBe(false);
    expect(validateLabel('x'.repeat(61)).ok).toBe(false);
    expect(validateEchoUrl('https://api.ipify.org?format=json').ok).toBe(true);
    for (const bad of ['http://api.ipify.org', 'https://user:pw@api.ipify.org', 'https://a.com/#x', 'ftp://a.com', 'javascript:alert(1)', 'https://', 'https://exa mple.com', '']) expect(validateEchoUrl(bad).ok, bad).toBe(false);
  });
});

describe('PowerShell invocation', () => {
  const add = (over: Record<string, unknown> = {}) => buildPsAdd(exe, { name: NAME, server: 'vpn.example.org', protocol: 'sstp', auth: 'mschapv2', ...over } as never);

  it('uses an absolute system path, an argument array and a FIXED encoded script', () => {
    const r = add();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(r.value.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-NoLogo']);
    const idx = r.value.args.indexOf('-EncodedCommand');
    expect(idx).toBeGreaterThan(-1);
    const decoded = Buffer.from(r.value.args[idx + 1] as string, 'base64').toString('utf16le');
    expect(decoded).toBe(POWERSHELL_SCRIPT);
    expect(encodePowerShell(POWERSHELL_SCRIPT)).toBe(r.value.args[idx + 1]);
  });

  it('values travel as JSON on stdin and never appear in argv or in the script', () => {
    const r = add({ server: 'unique-host-xyz.example.org', protocol: 'l2tp', psk: 'PSK-Sentinel/*&' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const argv = r.value.args.join(' ');
    expect(argv).not.toContain('unique-host-xyz');
    expect(argv).not.toContain('PSK-Sentinel');
    expect(argv).not.toContain(NAME);
    expect(POWERSHELL_SCRIPT).not.toContain('unique-host-xyz');
    const payload = JSON.parse(r.value.stdin) as Record<string, unknown>;
    expect(payload).toMatchObject({ op: 'add', name: NAME, server: 'unique-host-xyz.example.org', tunnel: 'L2tp', auth: 'MSChapv2', encryption: 'Required', psk: 'PSK-Sentinel/*&' });
  });

  it('the script has no interpolation, never remembers credentials and checks the managed prefix itself', () => {
    expect(POWERSHELL_SCRIPT).not.toMatch(/\$\(|\$\{|`/);
    expect(POWERSHELL_SCRIPT).toContain('RememberCredential = $false');
    expect(POWERSHELL_SCRIPT).toContain("'^DevBrowser - [a-z0-9]{8,32}$'");
    expect(POWERSHELL_SCRIPT).not.toMatch(/Invoke-Expression|iex |Start-Process|Set-ItemProperty|New-ItemProperty|reg add|netsh/i);
    expect(POWERSHELL_SCRIPT).not.toMatch(/-AllUserConnection/);
  });

  it('rejects malicious or malformed parameters before anything is built', () => {
    expect(add({ server: 'a.com"; calc.exe; "' }).ok).toBe(false);
    expect(add({ name: 'Work VPN' }).ok).toBe(false);
    expect(add({ name: 'DevBrowser - 0123456789ab"; x' }).ok).toBe(false);
    expect(add({ protocol: 'pptp' }).ok).toBe(false);
    expect(add({ auth: 'eap' }).ok).toBe(false);
    expect(add({ psk: 'x' }).ok).toBe(false); // psk with sstp
    expect(add({ protocol: 'l2tp', psk: 'bad"key' }).ok).toBe(false);
    expect(buildPsGet(exe, 'Work VPN').ok).toBe(false);
    expect(buildPsRemove(exe, 'Work VPN').ok).toBe(false);
    expect(buildPsRemove(exe, NAME).ok).toBe(true);
  });

  it('IKEv2 is built with EAP only; password protocols are refused for IKEv2 and EAP for L2TP/SSTP', () => {
    const ok = add({ protocol: 'ikev2', auth: 'eap' });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(JSON.parse(ok.value.stdin)).toMatchObject({ tunnel: 'Ikev2', auth: 'Eap' });
    for (const a of ['mschapv2', 'chap', 'pap']) expect(add({ protocol: 'ikev2', auth: a }).ok, a).toBe(false);
    expect(add({ protocol: 'sstp', auth: 'eap' }).ok).toBe(false);
    expect(add({ protocol: 'l2tp', auth: 'eap' }).ok).toBe(false);
    expect(add({ protocol: 'l2tp', auth: 'chap' }).ok).toBe(true);
  });

  it('non-ASCII values are escaped so the console code page cannot change them', () => {
    const s = asciiJson({ psk: 'ключ-密码' });
    expect(/^[\x20-\x7e]*$/.test(s)).toBe(true);
    expect(JSON.parse(s)).toEqual({ psk: 'ключ-密码' });
  });

  it('a hostile system root cannot redirect the executables', () => {
    expect(systemExecutables('\\\\evil\\share').powershell.startsWith('C:\\Windows')).toBe(true);
    expect(systemExecutables('').rasdial).toBe('C:\\Windows\\System32\\rasdial.exe');
  });
});

describe('rasdial invocation', () => {
  it('passes entry, user and password as separate arguments (no shell string)', () => {
    const r = buildRasdialConnect(exe, NAME, 'vpn', 'p;a|s&s$(x)`y\' z');
    expect(r).toEqual({ ok: true, value: { file: 'C:\\Windows\\System32\\rasdial.exe', args: [NAME, 'vpn', 'p;a|s&s$(x)`y\' z'] } });
  });
  it('refuses profiles that are not ours and unsafe credentials', () => {
    expect(buildRasdialConnect(exe, 'Work VPN', 'a', 'b').ok).toBe(false);
    expect(buildRasdialConnect(exe, NAME, '/user', 'b').ok).toBe(false);
    expect(buildRasdialConnect(exe, NAME, 'a', '/disconnect').ok).toBe(false);
    expect(buildRasdialConnect(exe, NAME, 'a', 'pw"').ok).toBe(false);
    expect(buildRasdialDisconnect(exe, NAME)).toEqual({ ok: true, value: { file: 'C:\\Windows\\System32\\rasdial.exe', args: [NAME, '/disconnect'] } });
    expect(buildRasdialDisconnect(exe, 'Work VPN').ok).toBe(false);
  });
});

describe('PowerShell output parsing', () => {
  it('reads the JSON document and tolerates a BOM and banner noise', () => {
    expect(parsePsOutput('\uFEFF{"ok":true,"data":{"a":1}}')).toEqual({ ok: true, data: { a: 1 } });
    expect(parsePsOutput('noise\n{"ok":true,"data":null}\n')).toEqual({ ok: true, data: null });
    expect(parsePsOutput('{"ok":false,"error":"boom"}')).toEqual({ ok: false, error: 'boom' });
  });
  it('anything else is an error, not data', () => {
    for (const bad of ['', 'not json', '{', '{"ok":"yes"}', '[1,2]', '#< CLIXML <Objs></Objs>']) expect(parsePsOutput(bad).ok, bad).toBe(false);
  });
  it('connection objects are coerced and foreign profile names dropped', () => {
    expect(toPsConnection({ name: NAME, server: 's', tunnel: 'Sstp', auth: 'MSChapv2', encryption: 'Required', status: 'Connected', remember: false })).toMatchObject({ name: NAME, status: 'Connected', remember: false });
    expect(toPsConnection({ name: 'Work VPN', status: 'Connected' })).toBeNull();
    expect(toPsConnection(null)).toBeNull();
    expect(toPsConnection('x')).toBeNull();
  });
  it('status names map to three states', () => {
    expect(normalizeStatus('Connected')).toBe('connected');
    expect(normalizeStatus('Connecting')).toBe('connecting');
    expect(normalizeStatus('Disconnected')).toBe('disconnected');
    expect(normalizeStatus('')).toBe('disconnected');
  });
});

describe('RAS error mapping', () => {
  it('maps the documented error numbers', () => {
    expect(mapRasError(691, 'sstp').reason).toBe('bad_credentials');
    expect(mapRasError(868, 'sstp').reason).toBe('dns_failed');
    expect(mapRasError(789, 'l2tp').reason).toBe('ipsec_failed');
    expect(mapRasError(800, 'l2tp').reason).toBe('unreachable');
    expect(mapRasError(623, 'l2tp').reason).toBe('profile_missing');
    expect(mapRasError(12345, 'l2tp').reason).toBe('os_error');
    expect(mapRasError(null, null).reason).toBe('os_error');
  });
  it('809 on L2TP explains the NAT problem with the Microsoft fix, and never claims to change the registry', () => {
    const f = mapRasError(809, 'l2tp');
    expect(f.reason).toBe('nat_traversal');
    expect(f.hint).toBe(NAT_HINT);
    expect(NAT_HINT).toContain('AssumeUDPEncapsulationContextOnSendRule');
    expect(NAT_HINT).toContain('KB926179');
    expect(NAT_HINT).toContain('does not change the registry');
    expect(mapRasError(809, 'sstp').hint).not.toContain('AssumeUDP');
  });
  it('extracts numbers from localized rasdial output', () => {
    expect(extractRasCode('Remote Access error 691 - Access denied')).toBe(691);
    expect(extractRasCode('Fehler 809: Die Netzwerkverbindung')).toBe(809);
    expect(extractRasCode('Successfully connected to X.')).toBeNull();
    expect(extractRasCode('')).toBeNull();
  });
});
