import { win32 } from 'node:path';
import type { VpnAuthMethod, VpnProtocol } from '../../../shared/vpn/types';
import { authAllowedFor, isAuthMethod, isManagedEntryName, isProtocol, validateSecret, validateServerAddress, validateUsername, type Check } from '../../../shared/vpn/validate';

/**
 * Command construction for the Windows VPN client. SECURITY (this is the command-injection surface):
 *  - Executables are started with an argument ARRAY through `ProcessRunner`; there is never a shell string.
 *  - PowerShell gets a FIXED script via -EncodedCommand. Every variable value (server, profile name, PSK, ...) travels
 *    as JSON on STDIN and is read with ConvertFrom-Json, so no value is ever spliced into script text, and the PSK
 *    never appears on a command line.
 *  - All values are validated here first (allow-list patterns) and the script validates names again.
 *  - rasdial takes the user name and password as arguments (it has no stdin/file option). KNOWN LIMITATION: while
 *    rasdial runs (seconds) another process of the same Windows user can read its command line. Mitigation: shortest
 *    possible lifetime, no logging of argv, and VPN Gate's credentials are public anyway. Documented in SECURITY.md.
 */

export type PsOp = 'probe' | 'list' | 'get' | 'add' | 'remove';

/** Windows PowerShell 5.1 hosts the VpnClient module. Absolute path so a PATH entry cannot substitute another one. */
export function systemExecutables(systemRoot: string): { powershell: string; rasdial: string } {
  const root = systemRoot && /^[A-Za-z]:\\/.test(systemRoot) ? systemRoot : 'C:\\Windows';
  return {
    powershell: win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    rasdial: win32.join(root, 'System32', 'rasdial.exe'),
  };
}

/**
 * The one PowerShell script. It contains NO interpolated data. Parameters come from stdin as JSON:
 * { op, name?, server?, tunnel?, auth?, encryption?, psk? }.
 * [verify on Windows] every cmdlet parameter below (checked by the Windows-only integration test in CI, which creates,
 * reads and removes a test profile without connecting).
 */
export const POWERSHELL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
function Emit($o) { [Console]::Out.Write((ConvertTo-Json -InputObject $o -Compress -Depth 5)) }
function Shape($c) {
  [pscustomobject]@{
    name = [string]$c.Name
    server = [string]$c.ServerAddress
    tunnel = [string]$c.TunnelType
    auth = (@($c.AuthenticationMethod | ForEach-Object { [string]$_ }) -join ',')
    encryption = [string]$c.EncryptionLevel
    status = [string]$c.ConnectionStatus
    remember = [bool]$c.RememberCredential
    splitTunneling = [bool]$c.SplitTunneling
  }
}
function RequireManaged($n) {
  if ($null -eq $n -or $n -isnot [string] -or $n -cnotmatch '^DevBrowser - [a-z0-9]{8,32}$') { throw 'Refusing to touch a profile that DevBrowser did not create.' }
}
try {
  $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
  switch ([string]$p.op) {
    'probe' {
      $m = Get-Command -Name Add-VpnConnection, Get-VpnConnection, Remove-VpnConnection -ErrorAction Stop
      Emit @{ ok = $true; data = @{ cmdlets = @($m | ForEach-Object { [string]$_.Name }) } }
    }
    'list' {
      $all = @(Get-VpnConnection -ErrorAction SilentlyContinue | Where-Object { $_.Name -cmatch '^DevBrowser - [a-z0-9]{8,32}$' } | ForEach-Object { Shape $_ })
      Emit @{ ok = $true; data = $all }
    }
    'get' {
      RequireManaged $p.name
      $c = Get-VpnConnection -ErrorAction SilentlyContinue | Where-Object { $_.Name -ceq $p.name } | Select-Object -First 1
      if ($null -eq $c) { Emit @{ ok = $true; data = $null } } else { Emit @{ ok = $true; data = (Shape $c) } }
    }
    'add' {
      RequireManaged $p.name
      if ([string]$p.server -notmatch '^[A-Za-z0-9.-]{1,253}$') { throw 'Invalid server address.' }
      $args2 = @{
        Name = [string]$p.name
        ServerAddress = [string]$p.server
        TunnelType = [string]$p.tunnel
        AuthenticationMethod = [string]$p.auth
        EncryptionLevel = [string]$p.encryption
        RememberCredential = $false
        Force = $true
      }
      if ($p.psk) { $args2['L2tpPsk'] = [string]$p.psk }
      Add-VpnConnection @args2
      $c = Get-VpnConnection -ErrorAction Stop | Where-Object { $_.Name -ceq $p.name } | Select-Object -First 1
      Emit @{ ok = $true; data = (Shape $c) }
    }
    'remove' {
      RequireManaged $p.name
      $c = Get-VpnConnection -ErrorAction SilentlyContinue | Where-Object { $_.Name -ceq $p.name } | Select-Object -First 1
      if ($null -eq $c) { Emit @{ ok = $true; data = @{ removed = $false } } }
      else { Remove-VpnConnection -Name $p.name -Force; Emit @{ ok = $true; data = @{ removed = $true } } }
    }
    default { throw 'Unknown operation.' }
  }
} catch {
  Emit @{ ok = $false; error = [string]$_.Exception.Message }
}
`;

export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export interface PsInvocation {
  file: string;
  args: string[];
  stdin: string;
}

export interface AddProfileParams {
  name: string;
  server: string;
  protocol: VpnProtocol;
  auth: VpnAuthMethod;
  /** Only for L2TP with a pre-shared key. Travels on stdin, never argv. */
  psk?: string | undefined;
  encryption?: 'Required' | 'Optional' | undefined;
}

const TUNNEL: Record<VpnProtocol, string> = { l2tp: 'L2tp', sstp: 'Sstp', ikev2: 'Ikev2' };
const AUTH: Record<VpnAuthMethod, string> = { mschapv2: 'MSChapv2', chap: 'Chap', pap: 'Pap', eap: 'Eap' };

export function buildPowerShell(exe: { powershell: string }, payload: Record<string, unknown>): PsInvocation {
  return {
    file: exe.powershell,
    args: ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand', encodePowerShell(POWERSHELL_SCRIPT)],
    stdin: asciiJson(payload),
  };
}

/** JSON with every non-ASCII character as a \uXXXX escape, so the console input code page cannot alter it. */
export function asciiJson(v: unknown): string {
  return JSON.stringify(v).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function buildPsProbe(exe: { powershell: string }): PsInvocation {
  return buildPowerShell(exe, { op: 'probe' });
}
export function buildPsList(exe: { powershell: string }): PsInvocation {
  return buildPowerShell(exe, { op: 'list' });
}
export function buildPsGet(exe: { powershell: string }, name: string): Check<PsInvocation> {
  if (!isManagedEntryName(name)) return { ok: false, error: 'Not a DevBrowser profile name.' };
  return { ok: true, value: buildPowerShell(exe, { op: 'get', name }) };
}
export function buildPsRemove(exe: { powershell: string }, name: string): Check<PsInvocation> {
  if (!isManagedEntryName(name)) return { ok: false, error: 'Not a DevBrowser profile name.' };
  return { ok: true, value: buildPowerShell(exe, { op: 'remove', name }) };
}
export function buildPsAdd(exe: { powershell: string }, p: AddProfileParams): Check<PsInvocation> {
  if (!isManagedEntryName(p.name)) return { ok: false, error: 'Not a DevBrowser profile name.' };
  const server = validateServerAddress(p.server);
  if (!server.ok) return server;
  if (!isProtocol(p.protocol)) return { ok: false, error: 'Unknown protocol.' };
  if (!isAuthMethod(p.auth)) return { ok: false, error: 'Unknown authentication method.' };
  if (!authAllowedFor(p.protocol, p.auth)) return { ok: false, error: p.protocol === 'ikev2' ? 'IKEv2 supports only EAP in DevBrowser (Windows rejects MS-CHAPv2, CHAP and PAP for IKEv2).' : 'EAP is only used with IKEv2.' };
  let psk: string | undefined;
  if (p.psk !== undefined) {
    if (p.protocol !== 'l2tp') return { ok: false, error: 'A pre-shared key is only used with L2TP.' };
    const k = validateSecret(p.psk, 'pre-shared key');
    if (!k.ok) return k;
    psk = k.value;
  }
  const payload: Record<string, unknown> = {
    op: 'add',
    name: p.name,
    server: server.value,
    tunnel: TUNNEL[p.protocol],
    auth: AUTH[p.auth],
    encryption: p.encryption === 'Optional' ? 'Optional' : 'Required',
    ...(psk !== undefined ? { psk } : {}),
  };
  return { ok: true, value: buildPowerShell(exe, payload) };
}

export interface RasdialInvocation {
  file: string;
  args: string[];
}

export function buildRasdialConnect(exe: { rasdial: string }, entry: string, username: string, password: string): Check<RasdialInvocation> {
  if (!isManagedEntryName(entry)) return { ok: false, error: 'Not a DevBrowser profile name.' };
  const u = validateUsername(username);
  if (!u.ok) return u;
  const p = validateSecret(password, 'password');
  if (!p.ok) return p;
  return { ok: true, value: { file: exe.rasdial, args: [entry, u.value, p.value] } };
}

export function buildRasdialDisconnect(exe: { rasdial: string }, entry: string): Check<RasdialInvocation> {
  if (!isManagedEntryName(entry)) return { ok: false, error: 'Not a DevBrowser profile name.' };
  return { ok: true, value: { file: exe.rasdial, args: [entry, '/disconnect'] } };
}

export interface PsConnection {
  name: string;
  server: string;
  tunnel: string;
  auth: string;
  encryption: string;
  status: string;
  remember: boolean;
  splitTunneling: boolean;
}

export type PsOutcome<T> = { ok: true; data: T } | { ok: false; error: string };

/** Parses the one JSON document the script writes; anything else (banner text, CLIXML noise) is an error, not data. */
export function parsePsOutput<T>(stdout: string): PsOutcome<T> {
  const text = stdout.replace(/^\uFEFF/, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return { ok: false, error: 'PowerShell returned no result.' };
  let v: unknown;
  try {
    v = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, error: 'PowerShell returned unreadable output.' };
  }
  if (typeof v !== 'object' || v === null) return { ok: false, error: 'PowerShell returned unreadable output.' };
  const o = v as { ok?: unknown; data?: unknown; error?: unknown };
  if (o.ok === true) return { ok: true, data: o.data as T };
  return { ok: false, error: typeof o.error === 'string' ? o.error.slice(0, 300) : 'PowerShell reported an error.' };
}

/** Coerces one connection object from the script into our shape (every field defaulted, nothing trusted). */
export function toPsConnection(raw: unknown): PsConnection | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const s = (k: string): string => (typeof r[k] === 'string' ? (r[k] as string).slice(0, 300) : '');
  if (!isManagedEntryName(s('name'))) return null;
  return { name: s('name'), server: s('server'), tunnel: s('tunnel'), auth: s('auth'), encryption: s('encryption'), status: s('status'), remember: r['remember'] === true, splitTunneling: r['splitTunneling'] === true };
}

export type OsConnectionStatus = 'connected' | 'connecting' | 'disconnected';

/** `ConnectionStatus` enum names are not localised. [verify on Windows] the exact names of the transitional states. */
export function normalizeStatus(status: string): OsConnectionStatus {
  const s = status.toLowerCase();
  if (s === 'connected') return 'connected';
  if (s === 'connecting' || s === 'disconnecting') return 'connecting';
  return 'disconnected';
}
