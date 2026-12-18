import type { VpnPhase, VpnStateDto, VpnVerification } from './types';

/** Honest wording for each verification outcome (used by the panel, the settings page and the tests). */
export const VERIFICATION_TEXT: Record<VpnVerification, string> = {
  verified: 'Connected (verified): Windows reports the tunnel as up and your public IP address changed.',
  'ip-unchanged': 'Connected — not verified: traffic may not be going through the VPN. Windows reports the tunnel as up, but your public IP address did not change.',
  'echo-failed': 'Connected — not verified: Windows reports the tunnel as up, but the IP check could not be completed.',
  'no-baseline': 'Connected — not verified: Windows reports the tunnel as up, but your IP address before connecting is unknown, so a change cannot be shown.',
  disabled: 'Connected — the IP check is turned off, so the tunnel is reported by Windows only.',
};

export const VPN_SYSTEM_WIDE_NOTE = 'The Windows VPN applies to all programs on this PC, not only DevBrowser.';

export const PHASE_LABELS: Record<VpnPhase, string> = {
  disconnected: 'Not connected',
  connecting: 'Connecting...',
  connected: 'Connected',
  disconnecting: 'Disconnecting...',
  reconnecting: 'Reconnecting...',
  error: 'Connection problem',
};

/** Short status line, e.g. "Connected (verified)". */
export function vpnHeadline(s: VpnStateDto): string {
  if (s.phase === 'connected') return s.verification === 'verified' ? 'Connected (verified)' : s.verification === 'disabled' ? 'Connected' : 'Connected — not verified';
  return PHASE_LABELS[s.phase];
}

export type VpnTone = 'ok' | 'warn' | 'danger' | 'muted';
export function vpnTone(s: VpnStateDto): VpnTone {
  if (s.phase === 'connected') return s.verification === 'verified' ? 'ok' : s.verification === 'disabled' ? 'ok' : 'warn';
  if (s.phase === 'error') return 'danger';
  if (s.phase === 'connecting' || s.phase === 'reconnecting' || s.phase === 'disconnecting') return 'warn';
  return 'muted';
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const p = (n: number): string => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
}
