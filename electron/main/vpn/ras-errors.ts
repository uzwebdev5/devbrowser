import type { VpnProtocol, VpnReason } from '../../../shared/vpn/types';

export interface RasFailure {
  reason: VpnReason;
  message: string;
  hint: string | null;
  code: number | null;
}

/** Microsoft's documented fix for L2TP/IPsec servers behind NAT (we never change the registry ourselves). */
export const NAT_HINT =
  'Windows blocks L2TP/IPsec to servers behind NAT unless the registry value AssumeUDPEncapsulationContextOnSendRule is set to 2 and the PC is restarted (Microsoft article KB926179). DevBrowser does not change the registry. Try an SSTP profile instead (it works through NAT), or apply the Microsoft fix yourself.';

/**
 * Windows RAS error codes that matter for VPN connections. rasdial exits with the RAS error number and prints
 * "Remote Access error NNN" in the user's language, so the NUMBER is what we trust, never the text.
 * Numbers: Microsoft "Routing and Remote Access Error Codes".
 */
export function mapRasError(code: number | null, protocol: VpnProtocol | null): RasFailure {
  switch (code) {
    case 691:
      return { reason: 'bad_credentials', code, message: 'The server rejected the user name or password (error 691).', hint: protocol === 'l2tp' || protocol === 'sstp' ? 'For VPN Gate servers the user name and password are both "vpn". For your own server, check the credentials and the authentication method.' : null };
    case 809:
      return {
        reason: 'nat_traversal',
        code,
        message: 'The server did not respond to the tunnel negotiation (error 809).',
        hint: protocol === 'l2tp' ? NAT_HINT : 'A firewall may be blocking the connection, or the server is down. Try another server.',
      };
    case 789:
    case 13801:
    case 13806:
      return { reason: 'ipsec_failed', code, message: `The IPsec security negotiation failed (error ${code}).`, hint: protocol === 'l2tp' ? 'The pre-shared key may be wrong, or the server does not accept L2TP/IPsec from Windows. For VPN Gate the key is "vpn". Try SSTP or another server.' : 'The server certificate or credentials were not accepted.' };
    case 800:
    case 678:
    case 651:
      return { reason: 'unreachable', code, message: `The VPN server could not be reached (error ${code}).`, hint: 'The server may be offline or blocked by a firewall. Public servers come and go; try another one.' };
    case 868:
      return { reason: 'dns_failed', code, message: 'The server name could not be resolved (error 868).', hint: 'Check the server address and your internet connection.' };
    case 718:
    case 619:
      return { reason: 'timeout', code, message: `The server stopped responding during the connection (error ${code}).`, hint: 'Try another server.' };
    case 623:
      return { reason: 'profile_missing', code, message: 'Windows cannot find the VPN profile (error 623).', hint: 'The profile was removed from Windows. Delete it here and add it again.' };
    case 633:
      return { reason: 'busy', code, message: 'The VPN connection is already in use or being set up (error 633).', hint: 'Wait a moment and try again.' };
    default:
      return { reason: 'os_error', code, message: code !== null ? `Windows could not connect (error ${code}).` : 'Windows could not connect.', hint: code !== null ? 'Search "Windows RAS error ' + code + '" on Microsoft Learn for details.' : null };
  }
}

/** First 3-5 digit RAS error number in rasdial's output ("Remote Access error 691 - ..."), or null. */
export function extractRasCode(text: string): number | null {
  const m = /(?:error|fehler|erreur|hata|ошибка)\D{0,4}(\d{3,5})/i.exec(text) ?? /\b(\d{3,5})\b/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 600 && n <= 14000 ? n : null;
}
