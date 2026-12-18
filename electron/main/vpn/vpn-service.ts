import { randomBytes } from 'node:crypto';
import type { VpnRepository, VpnProfileRow } from '../../../database';
import { AppError } from '../../../database/errors';
import {
  VPN_LIMITS,
  VPN_PROTOCOL_LABELS,
  type VpnAuthMethod,
  type VpnCreateProfileRequest,
  type VpnOverviewDto,
  type VpnPanelState,
  type VpnProfileDto,
  type VpnProtocol,
  type VpnServerListDto,
  type VpnSettingsDto,
  type VpnStateDto,
} from '../../../shared/vpn/types';
import { authAllowedFor, isAuthMethod, isManagedEntryName, isProtocol, makeEntryName, validateEchoUrl, validateLabel, validateSecret, validateServerAddress, validateUsername } from '../../../shared/vpn/validate';
import type { SettingsService } from '../settings/settings-service';
import type { FetchLike } from '../ai/provider';
import type { SecretBox } from '../ai/key-store';
import { ConnectTargetFactory } from './target-factory';
import { CredentialManager } from './credentials';
import { VpnConnectionManager, type ManagerDeps } from './connection-manager';
import { CustomProvider } from './custom-provider';
import { fetchPublicIp } from './ip-check';
import { childProcessRunner, type ProcessRunner } from './process-runner';
import type { VpnProvider } from './provider';
import type { MonitorTimers } from './status-monitor';
import { makeFetchText, VpnGateProvider, VPNGATE_PUBLIC_CREDENTIALS, type FetchText } from './vpngate-provider';
import { VpnSystemError, WindowsRasAdapter, type VpnSystemAdapter } from './windows-ras-adapter';

/** A problem with a request that has a message safe to show to the user (the IPC layer turns it into INVALID_ARGUMENT). */
export class VpnUserError extends Error {
  constructor(
    message: string,
    readonly code: 'invalid' | 'unsupported' | 'confirmation' | 'not_found' | 'busy' = 'invalid',
  ) {
    super(message);
    this.name = 'VpnUserError';
  }
}

export interface VpnServiceOptions {
  repo: VpnRepository;
  settings: SettingsService;
  box: SecretBox;
  /** Electron `net.fetch` in the app; used for the server list and the IP echo. */
  fetch: FetchLike;
  runner?: ProcessRunner;
  platform?: NodeJS.Platform;
  systemRoot?: string;
  /** Tests inject a fake adapter / fake list download / fake clock. */
  system?: VpnSystemAdapter;
  fetchText?: FetchText;
  resetConnections?: () => Promise<void>;
  timers?: MonitorTimers;
  now?: () => number;
  manager?: Partial<Pick<ManagerDeps, 'monitorIntervalMs' | 'reconnectDelaysMs' | 'verifyRetryDelaysMs' | 'connectTimeoutMs'>>;
  log?: (m: string) => void;
}

/**
 * DevVPN facade used by the IPC layer. Owns the providers, the Windows adapter, the credential manager and the
 * connection manager; independent of the browser core (it never touches tabs, sessions or windows).
 */
export class VpnService {
  readonly system: VpnSystemAdapter;
  readonly manager: VpnConnectionManager;
  readonly vpngate: VpnGateProvider;
  readonly custom = new CustomProvider();
  private readonly creds: CredentialManager;
  private readonly targets: ConnectTargetFactory;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly o: VpnServiceOptions) {
    this.system = o.system ?? new WindowsRasAdapter({ runner: o.runner ?? childProcessRunner, ...(o.platform ? { platform: o.platform } : {}), ...(o.systemRoot ? { systemRoot: o.systemRoot } : {}) });
    this.creds = new CredentialManager(o.box);
    this.vpngate = new VpnGateProvider({ fetchText: o.fetchText ?? makeFetchText(o.fetch), ...(o.now ? { now: o.now } : {}) });
    this.targets = new ConnectTargetFactory(o.repo, this.creds);
    this.manager = new VpnConnectionManager({
      system: this.system,
      loadTarget: (id) => this.targets.load(id),
      fetchIp: () => fetchPublicIp(o.fetch, this.o.settings.get('vpn.ip_echo_url')),
      settings: { verifyIp: () => o.settings.get('vpn.verify_ip'), autoReconnect: () => o.settings.get('vpn.auto_reconnect') },
      ...(o.resetConnections ? { resetConnections: o.resetConnections } : {}),
      onConnected: (id, at) => {
        try {
          o.repo.touchConnected(id, at);
        } catch {
          /* cosmetic */
        }
      },
      ...(o.now ? { now: o.now } : {}),
      ...(o.timers ? { timers: o.timers } : {}),
      ...(o.log ? { log: o.log } : {}),
      ...o.manager,
    });
    this.manager.setEntryLookup((entry) => o.repo.getByEntry(entry)?.id);
    this.manager.onChange(() => this.emit());
  }

  get supported(): boolean {
    return this.system.supported;
  }

  /** At startup: show a tunnel that is already up (the Windows VPN outlives the app). */
  init(): Promise<void> {
    return this.manager.adoptExisting();
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private emit(): void {
    for (const cb of this.listeners) {
      try {
        cb();
      } catch {
        /* ignore */
      }
    }
  }

  providers(): VpnProvider[] {
    return [this.vpngate, this.custom];
  }

  // ---------- settings ----------
  settingsDto(): VpnSettingsDto {
    const s = this.o.settings;
    return { verifyIp: s.get('vpn.verify_ip'), ipEchoUrl: s.get('vpn.ip_echo_url'), autoReconnect: s.get('vpn.auto_reconnect'), systemConfirmed: s.get('vpn.system_confirmed') };
  }

  setSettings(patch: { verifyIp?: boolean; ipEchoUrl?: string; autoReconnect?: boolean }): VpnSettingsDto {
    const s = this.o.settings;
    if (patch.ipEchoUrl !== undefined) {
      const u = validateEchoUrl(patch.ipEchoUrl);
      if (!u.ok) throw new VpnUserError(u.error);
      s.set('vpn.ip_echo_url', u.value);
    }
    if (patch.verifyIp !== undefined) s.set('vpn.verify_ip', patch.verifyIp);
    if (patch.autoReconnect !== undefined) s.set('vpn.auto_reconnect', patch.autoReconnect);
    this.emit();
    return this.settingsDto();
  }

  systemConfirmed(): boolean {
    return this.o.settings.get('vpn.system_confirmed');
  }
  markConfirmed(): void {
    this.o.settings.set('vpn.system_confirmed', true);
  }

  // ---------- views ----------
  state(): VpnStateDto {
    return this.manager.state();
  }

  panelState(): VpnPanelState {
    return {
      supported: this.supported,
      state: this.state(),
      profiles: this.o.repo.list().map((p) => ({ id: p.id, label: p.name, protocol: p.protocol, serverAddress: p.serverAddress })),
      verifyIp: this.o.settings.get('vpn.verify_ip'),
    };
  }

  private profileDto(p: VpnProfileRow, present: Set<string> | null): VpnProfileDto {
    return {
      id: p.id,
      label: p.name,
      source: p.source,
      serverAddress: p.serverAddress,
      protocol: p.protocol,
      country: p.config.country ?? null,
      systemEntryName: p.systemEntryName,
      presentInWindows: present ? present.has(p.systemEntryName) : null,
      hasCredentials: p.usernameEnc !== null && p.secretEnc !== null,
      lastConnectedAt: p.lastConnectedAt,
    };
  }

  async overview(): Promise<VpnOverviewDto> {
    const rows = this.o.repo.list();
    let present: Set<string> | null = null;
    let orphans: string[] = [];
    if (this.supported) {
      try {
        const sys = await this.system.listManaged();
        present = new Set(sys.map((c) => c.name));
        const known = new Set(rows.map((r) => r.systemEntryName));
        orphans = sys.map((c) => c.name).filter((n) => !known.has(n));
      } catch (e) {
        this.o.log?.(`vpn: could not list Windows profiles: ${e instanceof Error ? e.message : 'error'}`);
      }
    }
    return {
      supported: this.supported,
      state: this.state(),
      profiles: rows.map((r) => this.profileDto(r, present)),
      orphans,
      settings: this.settingsDto(),
      providers: this.providers().map((p) => ({ id: p.id, name: p.name, protocols: [...p.capabilities.protocols], limitations: [...p.limitations] })),
    };
  }

  async listServers(refresh: boolean): Promise<VpnServerListDto> {
    this.requireSupported();
    return this.vpngate.listServers({ refresh });
  }

  private requireSupported(): void {
    if (!this.supported) throw new VpnUserError('DevVPN requires Windows.', 'unsupported');
  }

  // ---------- profiles ----------
  /**
   * Creates the Windows VPN profile and the database row. The caller must have obtained the user's explicit confirmation
   * (`confirmed`) the first time, because this changes the user's system (a profile in Windows Settings > Network > VPN).
   */
  async createProfile(req: VpnCreateProfileRequest, confirmed: boolean): Promise<VpnProfileDto> {
    this.requireSupported();
    if (!confirmed && !this.systemConfirmed()) throw new VpnUserError('Creating a Windows VPN profile needs your confirmation.', 'confirmation');
    if (this.o.repo.list().length >= VPN_LIMITS.maxProfiles) throw new VpnUserError('There are too many VPN profiles. Delete one first.');

    let label: string;
    let server: string;
    let protocol: VpnProtocol;
    let auth: VpnAuthMethod = 'mschapv2';
    let username: string;
    let password: string;
    let psk: string | undefined;
    let country: string | null = null;
    if (req.source === 'vpngate') {
      const s = this.vpngate.find(req.serverId);
      if (!s) throw new VpnUserError('That server is not in the current list. Refresh the list and pick again.', 'not_found');
      if (req.protocol !== 'l2tp' && req.protocol !== 'sstp') throw new VpnUserError('VPN Gate supports L2TP and SSTP here.');
      protocol = req.protocol;
      server = req.protocol === 'sstp' ? s.sstpHost : s.ip;
      label = `VPN Gate - ${s.countryCode} - ${s.ip} - ${VPN_PROTOCOL_LABELS[protocol]}`;
      username = VPNGATE_PUBLIC_CREDENTIALS.username;
      password = VPNGATE_PUBLIC_CREDENTIALS.password;
      psk = protocol === 'l2tp' ? VPNGATE_PUBLIC_CREDENTIALS.psk : undefined;
      country = s.country;
    } else {
      const l = validateLabel(req.label);
      if (!l.ok) throw new VpnUserError(l.error);
      label = l.value;
      protocol = req.protocol;
      if (!isProtocol(protocol)) throw new VpnUserError('Unknown protocol.');
      if (!isAuthMethod(req.auth)) throw new VpnUserError('Unknown authentication method.');
      if (!authAllowedFor(protocol, req.auth)) throw new VpnUserError(protocol === 'ikev2' ? 'IKEv2 supports only EAP here.' : 'EAP is only used with IKEv2.');
      auth = req.auth;
      const sv = validateServerAddress(req.server);
      if (!sv.ok) throw new VpnUserError(sv.error);
      server = sv.value;
      const u = validateUsername(req.username);
      if (!u.ok) throw new VpnUserError(u.error);
      username = u.value;
      const pw = validateSecret(req.password, 'password');
      if (!pw.ok) throw new VpnUserError(pw.error);
      password = pw.value;
      if (req.psk !== undefined && req.psk !== '') {
        if (protocol !== 'l2tp') throw new VpnUserError('A pre-shared key is only used with L2TP.');
        const k = validateSecret(req.psk, 'pre-shared key');
        if (!k.ok) throw new VpnUserError(k.error);
        psk = k.value;
      }
    }
    if (this.o.repo.list().some((p) => p.name === label)) throw new VpnUserError('A VPN profile with this name already exists.');

    // Seal first: if the OS key store is unavailable nothing has been changed on the system yet.
    const sealed = await this.creds.seal({ username, password, ...(psk !== undefined ? { psk } : {}) });

    let entry = makeEntryName(randomBytes(6).toString('hex'));
    while (this.o.repo.getByEntry(entry)) entry = makeEntryName(randomBytes(6).toString('hex'));
    try {
      await this.system.createProfile({ name: entry, server, protocol, auth, ...(psk !== undefined ? { psk } : {}) });
    } catch (e) {
      throw this.asUser(e, 'Windows could not create the VPN profile');
    }
    let row: VpnProfileRow;
    try {
      row = this.o.repo.create({ name: label, source: req.source, serverAddress: server, protocol, usernameEnc: sealed.usernameEnc, secretEnc: sealed.secretEnc, config: { auth, country }, systemEntryName: entry });
    } catch (e) {
      // Do not leave a profile in Windows that we have no record of.
      await this.system.removeProfile(entry).catch(() => undefined);
      throw e instanceof AppError ? new VpnUserError(e.message) : e;
    }
    if (!this.systemConfirmed()) this.markConfirmed();
    this.emit();
    return this.profileDto(row, new Set([entry]));
  }

  /** Removes the profile from Windows (only a DevBrowser-named one) and from the database. */
  async deleteProfile(id: string): Promise<void> {
    const row = this.o.repo.get(id);
    if (!row) throw new VpnUserError('That VPN profile no longer exists.', 'not_found');
    const st = this.manager.state();
    if (st.profileId === id && st.phase !== 'disconnected' && st.phase !== 'error') await this.manager.disconnect();
    if (!isManagedEntryName(row.systemEntryName)) throw new VpnUserError('This profile is not a DevBrowser profile in Windows and will not be touched.');
    if (this.supported) {
      try {
        await this.system.removeProfile(row.systemEntryName);
      } catch (e) {
        throw this.asUser(e, 'Windows could not remove the VPN profile');
      }
    }
    this.o.repo.delete(id);
    this.manager.forget(id);
    this.emit();
  }

  /** Removes a leftover "DevBrowser - ..." profile from Windows that has no record in the database. */
  async removeOrphan(name: string): Promise<void> {
    this.requireSupported();
    if (!isManagedEntryName(name)) throw new VpnUserError('Not a DevBrowser profile name.');
    if (this.o.repo.getByEntry(name)) throw new VpnUserError('That profile is in use; delete it from the profile list instead.');
    try {
      await this.system.removeProfile(name);
    } catch (e) {
      throw this.asUser(e, 'Windows could not remove the VPN profile');
    }
    this.emit();
  }

  private asUser(e: unknown, prefix: string): Error {
    if (e instanceof VpnSystemError) return new VpnUserError(e.kind === 'unsupported' ? e.message : `${prefix}: ${e.message}`);
    return e instanceof Error ? e : new Error(prefix);
  }

  // ---------- connection ----------
  async connect(profileId: string): Promise<VpnStateDto> {
    this.requireSupported();
    return this.manager.connect(profileId);
  }
  disconnect(): Promise<VpnStateDto> {
    return this.manager.disconnect();
  }
  cancel(): void {
    this.manager.cancel();
  }
  reconnect(): Promise<VpnStateDto> {
    this.requireSupported();
    return this.manager.reconnect();
  }

  dispose(): void {
    this.manager.dispose();
    this.listeners.clear();
  }
}
