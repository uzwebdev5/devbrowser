/** DevVPN types shared by main, the chrome UI, the panel and the settings page. No logic beyond constants. */

export type VpnProtocol = 'l2tp' | 'sstp' | 'ikev2';
export type VpnSource = 'vpngate' | 'custom';
export type VpnAuthMethod = 'mschapv2' | 'chap' | 'pap' | 'eap';

export const VPN_PROTOCOL_LABELS: Record<VpnProtocol, string> = { l2tp: 'L2TP/IPsec', sstp: 'SSTP', ikev2: 'IKEv2' };
export const VPN_SOURCE_LABELS: Record<VpnSource, string> = { vpngate: 'VPN Gate (public volunteer servers)', custom: 'Custom server' };

/** Connection state machine phases. */
export type VpnPhase = 'disconnected' | 'connecting' | 'connected' | 'disconnecting' | 'reconnecting' | 'error';

/** Why the manager is in its current phase (shown to the user next to a plain-language message). */
export type VpnReason =
  | 'user_cancelled'
  | 'user_disconnected'
  | 'bad_credentials'
  | 'unreachable'
  | 'nat_traversal'
  | 'ipsec_failed'
  | 'dns_failed'
  | 'timeout'
  | 'os_error'
  | 'dropped'
  | 'profile_missing'
  | 'status_mismatch'
  | 'not_windows'
  | 'key_store'
  | 'busy';

/**
 * Result of checking that traffic really leaves through the tunnel.
 * - verified: Windows reports Connected AND the public IP seen by the echo service changed.
 * - ip-unchanged: Windows says Connected but the public IP is the same: traffic may NOT be going through the VPN.
 * - echo-failed: the echo service could not be reached after connecting.
 * - no-baseline: the IP before connecting is unknown (could not be fetched, or DevBrowser started while connected).
 * - disabled: the user turned the IP check off.
 */
export type VpnVerification = 'verified' | 'ip-unchanged' | 'echo-failed' | 'no-baseline' | 'disabled';

export interface VpnStateDto {
  phase: VpnPhase;
  reason: VpnReason | null;
  /** Plain-language explanation for `reason` / the failure; null when nothing to explain. */
  message: string | null;
  /** Extra help for known failures (for example the Microsoft fix for error 809). */
  hint: string | null;
  /** Numeric Windows RAS error code when rasdial reported one. */
  rasError: number | null;
  profileId: string | null;
  profileLabel: string | null;
  serverAddress: string | null;
  protocol: VpnProtocol | null;
  /** ms since epoch when the OS reported the tunnel as up. */
  connectedAt: number | null;
  verification: VpnVerification | null;
  publicIp: string | null;
  previousIp: string | null;
  /** 0 when not reconnecting. */
  reconnectAttempt: number;
  reconnectMax: number;
}

export interface VpnProfileDto {
  id: string;
  label: string;
  source: VpnSource;
  serverAddress: string;
  protocol: VpnProtocol;
  country: string | null;
  /** Name of the profile inside Windows (Settings > Network > VPN). */
  systemEntryName: string;
  /** Whether the profile still exists in Windows (it can be removed there by the user). */
  presentInWindows: boolean | null;
  hasCredentials: boolean;
  lastConnectedAt: number | null;
}

export interface VpnSettingsDto {
  verifyIp: boolean;
  ipEchoUrl: string;
  autoReconnect: boolean;
  systemConfirmed: boolean;
}

export const DEFAULT_IP_ECHO_URL = 'https://api.ipify.org?format=json';

export interface VpnOverviewDto {
  /** False off Windows: the UI shows "DevVPN requires Windows" and nothing else works. */
  supported: boolean;
  state: VpnStateDto;
  profiles: VpnProfileDto[];
  /** DevBrowser-named profiles found in Windows that are not in our database. */
  orphans: string[];
  settings: VpnSettingsDto;
  providers: VpnProviderInfoDto[];
}

export interface VpnProviderInfoDto {
  id: VpnSource;
  name: string;
  protocols: VpnProtocol[];
  limitations: string[];
}

export interface VpnServerDto {
  /** Stable id inside one list: the server IP. */
  id: string;
  hostName: string;
  ip: string;
  country: string;
  countryCode: string;
  score: number;
  pingMs: number | null;
  speedMbps: number | null;
  sessions: number;
  uptimeDays: number | null;
  totalUsers: number;
  logPolicy: string;
  /** Address to use for SSTP (the project's DDNS name, which its certificate matches). */
  sstpHost: string;
  l2tp: boolean;
  sstp: boolean;
}

export interface VpnServerListDto {
  servers: VpnServerDto[];
  fetchedAt: number | null;
  /** Rows dropped because they failed validation. */
  skipped: number;
  error: string | null;
  source: string;
}

export type VpnCreateProfileRequest =
  | { source: 'vpngate'; serverId: string; protocol: 'l2tp' | 'sstp' }
  | {
      source: 'custom';
      label: string;
      server: string;
      protocol: VpnProtocol;
      auth: VpnAuthMethod;
      username: string;
      password: string;
      psk?: string;
    };

/** What the toolbar button and the panel show. */
export interface VpnPanelState {
  supported: boolean;
  state: VpnStateDto;
  profiles: { id: string; label: string; protocol: VpnProtocol; serverAddress: string }[];
  verifyIp: boolean;
}

export const VPN_LIMITS = {
  maxServerListBytes: 12 * 1024 * 1024,
  maxServers: 6000,
  maxProfiles: 50,
  reconnectMax: 3,
  connectTimeoutMs: 60_000,
} as const;
