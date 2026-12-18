import type { VpnProtocol, VpnServerListDto, VpnSource } from '../../../shared/vpn/types';

export interface VpnCredentials {
  username: string;
  password: string;
  /** L2TP/IPsec pre-shared key, when the protocol uses one. */
  psk?: string | undefined;
}

export interface VpnProviderCapabilities {
  protocols: readonly VpnProtocol[];
  /** True when the provider publishes a server list we can show. */
  listsServers: boolean;
  /** Whether credentials are supplied by the user (custom) or are the provider's public ones. */
  userSuppliedCredentials: boolean;
}

/**
 * A source of VPN servers and credentials. It knows NOTHING about Windows: the system adapter turns the result into a
 * Windows profile and a connection. New providers (a commercial service, WireGuard later) implement this interface.
 */
export interface VpnProvider {
  readonly id: VpnSource;
  readonly name: string;
  readonly capabilities: VpnProviderCapabilities;
  /** Honest, user-facing limitations (shown in the UI and docs). */
  readonly limitations: readonly string[];
  listServers(opts: { refresh: boolean; signal?: AbortSignal }): Promise<VpnServerListDto>;
}
