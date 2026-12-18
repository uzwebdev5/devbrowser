import { VPN_LIMITS, type VpnServerDto, type VpnServerListDto } from '../../../shared/vpn/types';
import { isIPv4 } from '../../../shared/vpn/validate';
import type { VpnProvider, VpnCredentials } from './provider';

/**
 * VPN Gate (University of Tsukuba academic project, https://www.vpngate.net). Public volunteer-run relays.
 * The list endpoint is an official CSV API. HTTPS is used and HTTP is never tried. [verify on Windows] that
 * the HTTPS endpoint answers from the owner's network (this could not be reached from the development container).
 * The list is treated as UNTRUSTED input: size-capped, parsed tolerantly, every field validated and normalised,
 * only a few fields are used and nothing from it is ever executed or interpreted.
 */
export const VPNGATE_LIST_URL = 'https://www.vpngate.net/api/iphone/';
/** The project documents these public credentials for every relay (user "vpn", password "vpn", IPsec key "vpn"). */
export const VPNGATE_PUBLIC_CREDENTIALS: Readonly<VpnCredentials> = Object.freeze({ username: 'vpn', password: 'vpn', psk: 'vpn' });
export const VPNGATE_LIMITATIONS: readonly string[] = [
  'Servers are run by volunteers. Anyone could be operating the one you pick, and DevBrowser cannot check who.',
  'Logging policies vary per server and are self-reported. The operator may see which sites you connect to. Do not use it for banking, passwords or other sensitive traffic.',
  'Servers appear and disappear all the time; a server that worked yesterday may be gone.',
  'The list is downloaded over HTTPS but its content is still untrusted data supplied by volunteers.',
  'Protocol support is what the project advertises: L2TP/IPsec on public relays and SSTP through the relay\'s opengw.net name. DevBrowser cannot know in advance which ones actually work.',
  'The user name, password and IPsec key are the same public values ("vpn") for everyone, so the connection is not protected by a secret credential.',
  'Windows applies the VPN to all programs on this PC, not only DevBrowser.',
];

/** Splits one CSV line, honouring double quotes ("" is a literal quote). Never throws. */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] as string;
    if (q) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const clean = (s: string, max: number): string => s.replace(CTRL, ' ').replace(/[<>"'`$\\]/g, '').trim().slice(0, max);
const int = (s: string | undefined): number | null => {
  if (s === undefined || !/^\d{1,15}$/.test(s.trim())) return null;
  return Number(s.trim());
};

const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/;
const CC_RE = /^[A-Za-z]{2}$/;

export interface ParsedServerList {
  servers: VpnServerDto[];
  skipped: number;
}

/** Column indexes come from the header row, so a reordered list still parses; unknown headers are ignored. */
export function parseVpnGateCsv(text: string, maxServers: number = VPN_LIMITS.maxServers): ParsedServerList {
  const servers: VpnServerDto[] = [];
  let skipped = 0;
  let cols: Record<string, number> | null = null;
  const seen = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('*')) continue;
    if (line.startsWith('#')) {
      cols = {};
      splitCsvLine(line.slice(1)).forEach((h, i) => {
        (cols as Record<string, number>)[h.trim().toLowerCase()] = i;
      });
      continue;
    }
    if (!cols) continue; // junk before the header
    if (servers.length >= maxServers) {
      skipped++;
      continue;
    }
    const f = splitCsvLine(line);
    const get = (name: string): string | undefined => {
      const i = (cols as Record<string, number>)[name];
      return i === undefined ? undefined : f[i];
    };
    const host = (get('hostname') ?? '').trim();
    const ip = (get('ip') ?? '').trim();
    const cc = (get('countryshort') ?? '').trim().toUpperCase();
    const country = clean(get('countrylong') ?? '', 64);
    if (!HOST_RE.test(host) || !isIPv4(ip) || ip.startsWith('127.') || ip === '0.0.0.0' || !CC_RE.test(cc) || country.length === 0 || seen.has(ip)) {
      skipped++;
      continue;
    }
    const score = int(get('score'));
    if (score === null) {
      skipped++;
      continue;
    }
    seen.add(ip);
    const ping = int(get('ping'));
    const speed = int(get('speed'));
    const uptime = int(get('uptime'));
    servers.push({
      id: ip,
      hostName: host,
      ip,
      country,
      countryCode: cc,
      score,
      pingMs: ping !== null && ping < 100_000 ? ping : null,
      speedMbps: speed !== null ? Math.round((speed / 1_000_000) * 10) / 10 : null,
      sessions: int(get('numvpnsessions')) ?? 0,
      uptimeDays: uptime !== null ? Math.round((uptime / 86_400_000) * 10) / 10 : null,
      totalUsers: int(get('totalusers')) ?? 0,
      logPolicy: clean(get('logtype') ?? '', 40) || 'not stated',
      // VPN Gate's SSTP certificate matches its DDNS name, not the IP. [verify on Windows]
      sstpHost: `${host.toLowerCase()}.opengw.net`,
      l2tp: true,
      sstp: true,
    });
  }
  servers.sort((a, b) => b.score - a.score);
  return { servers, skipped };
}

export type FetchText = (url: string, opts: { signal: AbortSignal; maxBytes: number }) => Promise<string>;

export interface VpnGateOptions {
  fetchText: FetchText;
  now?: () => number;
  /** How long a downloaded list is reused (the API asks clients not to poll often). */
  cacheMs?: number;
  url?: string;
  timeoutMs?: number;
}

export class VpnGateProvider implements VpnProvider {
  readonly id = 'vpngate' as const;
  readonly name = 'VPN Gate';
  readonly capabilities = { protocols: ['l2tp', 'sstp'] as const, listsServers: true, userSuppliedCredentials: false };
  readonly limitations = VPNGATE_LIMITATIONS;
  private cache: VpnServerListDto | null = null;
  private readonly now: () => number;

  constructor(private readonly o: VpnGateOptions) {
    this.now = o.now ?? Date.now;
  }

  private url(): string {
    return this.o.url ?? VPNGATE_LIST_URL;
  }

  cached(): VpnServerListDto | null {
    return this.cache;
  }

  /** Finds a server of the last downloaded list (profile creation uses ids from it, never raw client input). */
  find(id: string): VpnServerDto | undefined {
    return this.cache?.servers.find((s) => s.id === id);
  }

  async listServers(opts: { refresh: boolean; signal?: AbortSignal }): Promise<VpnServerListDto> {
    const ttl = this.o.cacheMs ?? 10 * 60_000;
    if (!opts.refresh && this.cache && this.cache.fetchedAt !== null && this.now() - this.cache.fetchedAt < ttl && this.cache.error === null) return this.cache;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 25_000);
    const onAbort = (): void => ctl.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const text = await this.o.fetchText(this.url(), { signal: ctl.signal, maxBytes: VPN_LIMITS.maxServerListBytes });
      const { servers, skipped } = parseVpnGateCsv(text);
      if (servers.length === 0) throw new Error('The list contained no usable servers.');
      this.cache = { servers, fetchedAt: this.now(), skipped, error: null, source: this.url() };
      return this.cache;
    } catch (err) {
      const msg = ctl.signal.aborted ? 'Downloading the server list timed out.' : err instanceof Error ? err.message : 'Could not download the server list.';
      // Keep showing the last good list, but say it is stale.
      return { servers: this.cache?.servers ?? [], fetchedAt: this.cache?.fetchedAt ?? null, skipped: this.cache?.skipped ?? 0, error: msg, source: this.url() };
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }
}

/** fetch + hard size cap + status check; used by the real app with Electron's `net.fetch`. */
export function makeFetchText(fetchFn: (url: string, init?: RequestInit) => Promise<Response>): FetchText {
  return async (url, { signal, maxBytes }) => {
    if (!url.startsWith('https://')) throw new Error('Refusing a non-HTTPS server list address.');
    const res = await fetchFn(url, { signal, redirect: 'follow', cache: 'no-store' });
    if (!res.ok) throw new Error(`The server list service answered HTTP ${res.status}.`);
    const len = Number(res.headers.get('content-length') ?? '0');
    if (len > maxBytes) throw new Error('The server list is larger than the allowed size.');
    if (!res.body) throw new Error('The server list was empty.');
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('The server list is larger than the allowed size.');
      }
      chunks.push(value);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));
  };
}
