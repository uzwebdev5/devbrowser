import type { VpnServerListDto } from '../../../shared/vpn/types';
import type { VpnProvider } from './provider';

export const CUSTOM_LIMITATIONS: readonly string[] = [
  'You enter the server yourself; DevBrowser cannot tell whether it is trustworthy or correctly configured.',
  'L2TP/IPsec with a pre-shared key and SSTP work with a user name and password. IKEv2 here supports user name and password only; certificate-based IKEv2 is not set up by DevBrowser: import the certificate and create the profile in Windows Settings > Network > VPN instead.',
  'rasdial receives the password as a command-line argument for a few seconds while connecting; other programs running as your Windows user could read it in that time. Use a dedicated VPN password.',
  'L2TP/IPsec to a server behind NAT may need a Windows registry change and a restart (Microsoft KB926179). DevBrowser never edits the registry; it explains the problem when Windows reports error 809.',
  'Windows applies the VPN to all programs on this PC, not only DevBrowser.',
];

/** User-entered server (IKEv2, SSTP or L2TP). There is no server list. */
export class CustomProvider implements VpnProvider {
  readonly id = 'custom' as const;
  readonly name = 'Custom server (IKEv2 / SSTP / L2TP)';
  readonly capabilities = { protocols: ['ikev2', 'sstp', 'l2tp'] as const, listsServers: false, userSuppliedCredentials: true };
  readonly limitations = CUSTOM_LIMITATIONS;
  async listServers(): Promise<VpnServerListDto> {
    return { servers: [], fetchedAt: null, skipped: 0, error: null, source: 'user-entered' };
  }
}
