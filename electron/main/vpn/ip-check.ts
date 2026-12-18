import { isIP } from 'node:net';
import type { VpnVerification } from '../../../shared/vpn/types';
import type { FetchLike } from '../ai/provider';

export const IP_ECHO_MAX_BYTES = 2048;

/** Extracts an IP address from an echo service answer: JSON {"ip":"..."} or plain text. Anything else is rejected. */
export function parseIpEcho(body: string): string | null {
  const text = body.trim().slice(0, IP_ECHO_MAX_BYTES);
  let candidate = text;
  if (text.startsWith('{')) {
    try {
      const v = JSON.parse(text) as Record<string, unknown>;
      const raw = v['ip'] ?? v['origin'] ?? v['query'];
      candidate = typeof raw === 'string' ? raw.trim() : '';
    } catch {
      return null;
    }
  }
  return isIP(candidate) !== 0 ? candidate : null;
}

export type EchoResult = { ok: true; ip: string } | { ok: false; error: string };

/**
 * Asks the configured HTTPS echo service which public address it sees. Goes through the main process `net` module
 * (the caller passes `net.fetch`); no cookies, no cache. Used before connecting (baseline) and after (check).
 */
export async function fetchPublicIp(fetchFn: FetchLike, url: string, timeoutMs = 8000): Promise<EchoResult> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { signal: ctl.signal, cache: 'no-store', credentials: 'omit', redirect: 'error', headers: { accept: 'application/json, text/plain' } });
    if (!res.ok) return { ok: false, error: `The IP check service answered HTTP ${res.status}.` };
    const len = Number(res.headers.get('content-length') ?? '0');
    if (len > IP_ECHO_MAX_BYTES) return { ok: false, error: 'The IP check answer was too large.' };
    const body = (await res.text()).slice(0, IP_ECHO_MAX_BYTES);
    const ip = parseIpEcho(body);
    return ip ? { ok: true, ip } : { ok: false, error: 'The IP check service did not return an IP address.' };
  } catch (e) {
    return { ok: false, error: ctl.signal.aborted ? 'The IP check timed out.' : e instanceof Error ? 'The IP check failed: ' + e.message.slice(0, 120) : 'The IP check failed.' };
  } finally {
    clearTimeout(timer);
  }
}

export interface VerifyInput {
  enabled: boolean;
  before: EchoResult | null;
  after: EchoResult | null;
}

/**
 * The honest verdict, evaluated only AFTER `Get-VpnConnection` reported Connected (the caller treats anything else as an
 * error first). "verified" additionally requires the public IP to differ from the pre-connect one. Nothing here can produce "verified" from a missing or failed measurement.
 */
export function evaluateVerification(v: VerifyInput): VpnVerification {
  if (!v.enabled) return 'disabled';
  if (!v.after || !v.after.ok) return 'echo-failed';
  if (!v.before || !v.before.ok) return 'no-baseline';
  return v.before.ip === v.after.ip ? 'ip-unchanged' : 'verified';
}

export { VERIFICATION_TEXT } from '../../../shared/vpn/text';
