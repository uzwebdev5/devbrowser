import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { VPN_PROTOCOL_LABELS, DEFAULT_IP_ECHO_URL, type VpnAuthMethod, type VpnOverviewDto, type VpnProfileDto, type VpnProtocol, type VpnServerDto, type VpnServerListDto } from '../../../shared/vpn/types';
import { VERIFICATION_TEXT, VPN_SYSTEM_WIDE_NOTE, formatDuration, vpnHeadline, vpnTone } from '../../services/vpn';
import { Btn, ErrorNote, cleanError, inputClass, useLoader } from '../common/ui';

const vpn = window.devbrowserPage.vpn;

function Box({ title, children, testId }: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section className="mb-5 rounded-xl border border-line bg-surface p-4 text-[13px]" data-testid={testId}>
      <h3 className="mb-2 text-[14px] font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Limitations({ items }: { items: string[] }) {
  return (
    <ul className="list-disc space-y-1 pl-5 text-[12px] text-muted" data-testid="vpn-limitations">
      {items.map((t) => (
        <li key={t}>{t}</li>
      ))}
    </ul>
  );
}

function StatusBox({ o, act }: { o: VpnOverviewDto; act: (p: Promise<unknown>) => void }) {
  const st = o.state;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (st.phase !== 'connected') return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [st.phase]);
  const tone = vpnTone(st);
  const cls = tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : tone === 'danger' ? 'text-danger' : 'text-muted';
  return (
    <Box title="Status" testId="vpn-status-box">
      <div className={`text-[15px] font-semibold ${cls}`} data-testid="vpn-state" data-phase={st.phase} data-verification={st.verification ?? 'none'}>
        {vpnHeadline(st)}
      </div>
      {st.phase === 'connected' && st.verification && <p className="mt-1 text-[12px]">{VERIFICATION_TEXT[st.verification]}</p>}
      {st.message && (st.phase === 'error' || st.phase === 'reconnecting' || st.phase === 'disconnected') && (
        <p className={`mt-1 text-[12px] ${st.phase === 'error' ? 'text-danger' : 'text-warn'}`} data-testid="vpn-state-message">
          {st.message}
          {st.rasError ? ` [RAS ${st.rasError}]` : ''}
        </p>
      )}
      {st.hint && <p className="mt-1 text-[12px] text-muted">{st.hint}</p>}
      {st.profileLabel && st.phase !== 'disconnected' && (
        <dl className="mt-2 grid grid-cols-[110px_1fr] gap-x-2 gap-y-0.5 text-[12px]">
          <dt className="text-muted">Profile</dt>
          <dd>{st.profileLabel}</dd>
          <dt className="text-muted">Server</dt>
          <dd>{st.serverAddress}</dd>
          <dt className="text-muted">Protocol</dt>
          <dd>{st.protocol ? VPN_PROTOCOL_LABELS[st.protocol] : ''}</dd>
          {st.phase === 'connected' && (
            <>
              <dt className="text-muted">Duration</dt>
              <dd>{st.connectedAt ? formatDuration(now - st.connectedAt) : 'connected before DevBrowser started'}</dd>
              <dt className="text-muted">Public IP now</dt>
              <dd>{st.publicIp ?? 'unknown'}</dd>
              <dt className="text-muted">Public IP before</dt>
              <dd>{st.previousIp ?? 'unknown'}</dd>
            </>
          )}
        </dl>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {(st.phase === 'connected' || st.phase === 'reconnecting') && (
          <Btn data-testid="vpn-disconnect-btn" onClick={() => act(vpn.disconnect())}>
            Disconnect
          </Btn>
        )}
        {(st.phase === 'connecting' || st.phase === 'reconnecting') && <Btn onClick={() => act(vpn.cancel())}>Cancel</Btn>}
        {st.phase === 'error' && st.profileId && <Btn onClick={() => act(vpn.reconnect())}>Reconnect</Btn>}
      </div>
      <p className="mt-2 text-[11px] text-muted">{VPN_SYSTEM_WIDE_NOTE} The connection stays up if you close DevBrowser; disconnect here or in Windows Settings → Network → VPN.</p>
    </Box>
  );
}

function ProfilesBox({ o, act }: { o: VpnOverviewDto; act: (p: Promise<unknown>) => void }) {
  const busy = o.state.phase !== 'disconnected' && o.state.phase !== 'error';
  const [confirmId, setConfirmId] = useState<string | null>(null);
  return (
    <Box title="Profiles" testId="vpn-profiles">
      {o.profiles.length === 0 && <p className="text-muted">No profiles yet. Pick a VPN Gate server below or add your own server.</p>}
      {o.profiles.map((p: VpnProfileDto) => (
        <div key={p.id} className="flex flex-wrap items-center gap-2 border-t border-line py-2 first:border-t-0" data-testid="vpn-profile" data-id={p.id}>
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{p.label}</div>
            <div className="truncate text-[12px] text-muted">
              {VPN_PROTOCOL_LABELS[p.protocol]} · {p.serverAddress} · Windows profile “{p.systemEntryName}”
              {p.presentInWindows === false ? ' · MISSING in Windows' : ''}
            </div>
          </div>
          <Btn disabled={busy || p.presentInWindows === false} data-testid="vpn-profile-connect" onClick={() => act(vpn.connect(p.id))}>
            Connect
          </Btn>
          {confirmId === p.id ? (
            <span className="flex items-center gap-2" role="alertdialog" aria-label="Delete profile" data-testid="vpn-delete-confirm">
              <span className="text-[12px]">Delete and remove “{p.systemEntryName}” from Windows?</span>
              <Btn
                danger
                data-testid="vpn-delete-yes"
                onClick={() => {
                  setConfirmId(null);
                  act(vpn.deleteProfile(p.id));
                }}
              >
                Delete
              </Btn>
              <Btn onClick={() => setConfirmId(null)}>Keep</Btn>
            </span>
          ) : (
            <Btn danger disabled={o.state.phase === 'connecting' || o.state.phase === 'disconnecting'} data-testid="vpn-profile-delete" onClick={() => setConfirmId(p.id)}>
              Delete
            </Btn>
          )}
        </div>
      ))}
      {o.orphans.length > 0 && (
        <div className="mt-3 border-t border-line pt-2">
          <p className="mb-1 text-[12px] text-muted">These Windows profiles were created by DevBrowser but are not in its list (for example after reinstalling). You can remove them:</p>
          {o.orphans.map((n) => (
            <div key={n} className="flex items-center gap-2 py-1" data-testid="vpn-orphan">
              <span className="flex-1 truncate">{n}</span>
              <Btn danger onClick={() => act(vpn.removeOrphan(n))}>
                Remove from Windows
              </Btn>
            </div>
          ))}
        </div>
      )}
    </Box>
  );
}

function VpnGateBox({ o, act }: { o: VpnOverviewDto; act: (p: Promise<unknown>) => void }) {
  const info = o.providers.find((p) => p.id === 'vpngate');
  const [list, setList] = useState<VpnServerListDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [country, setCountry] = useState('');
  const [protocol, setProtocol] = useState<'l2tp' | 'sstp'>('l2tp');
  const [minSpeed, setMinSpeed] = useState(0);
  const [maxPing, setMaxPing] = useState(0);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'score' | 'speed' | 'ping'>('score');
  const load = (refresh: boolean): void => {
    setLoading(true);
    setErr(null);
    vpn
      .listServers(refresh)
      .then((l) => {
        setList(l);
        if (l.error) setErr(l.error);
      })
      .catch((e: unknown) => setErr(cleanError(e)))
      .finally(() => setLoading(false));
  };
  const countries = useMemo(() => [...new Map((list?.servers ?? []).map((s) => [s.countryCode, s.country])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [list]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const rows = (list?.servers ?? []).filter(
      (s) => (!country || s.countryCode === country) && (protocol === 'l2tp' ? s.l2tp : s.sstp) && (minSpeed <= 0 || (s.speedMbps ?? 0) >= minSpeed) && (maxPing <= 0 || (s.pingMs !== null && s.pingMs <= maxPing)) && (!t || s.ip.includes(t) || s.hostName.toLowerCase().includes(t) || s.country.toLowerCase().includes(t)),
    );
    rows.sort((a, b) => (sort === 'speed' ? (b.speedMbps ?? 0) - (a.speedMbps ?? 0) : sort === 'ping' ? (a.pingMs ?? 1e9) - (b.pingMs ?? 1e9) : b.score - a.score));
    return rows.slice(0, 100);
  }, [list, country, protocol, minSpeed, maxPing, q, sort]);
  return (
    <Box title="VPN Gate public servers" testId="vpn-gate">
      <p className="mb-2 text-[12px] text-muted">
        VPN Gate is an academic project of the University of Tsukuba (Japan) with servers run by volunteers. Read the limitations before using it.
      </p>
      <Limitations items={info?.limitations ?? []} />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Btn disabled={loading} data-testid="vpn-gate-load" onClick={() => load(list !== null)}>
          {list ? 'Refresh list' : 'Load server list'}
        </Btn>
        {list?.fetchedAt && <span className="text-[12px] text-muted">Downloaded {new Date(list.fetchedAt).toLocaleTimeString()} · {list.servers.length} servers{list.skipped ? ` · ${list.skipped} invalid rows ignored` : ''}</span>}
      </div>
      <ErrorNote message={err} />
      {list && list.servers.length > 0 && (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
            <select className={inputClass} value={country} onChange={(e) => setCountry(e.target.value)} aria-label="Country">
              <option value="">All countries</option>
              {countries.map(([cc, name]) => (
                <option key={cc} value={cc}>
                  {name}
                </option>
              ))}
            </select>
            <select className={inputClass} value={protocol} onChange={(e) => setProtocol(e.target.value as 'l2tp' | 'sstp')} aria-label="Protocol" data-testid="vpn-gate-protocol">
              <option value="l2tp">L2TP/IPsec</option>
              <option value="sstp">SSTP</option>
            </select>
            <label className="flex items-center gap-1">
              Min speed (Mbps)
              <input type="number" min={0} className={`${inputClass} w-20`} value={minSpeed} onChange={(e) => setMinSpeed(Number(e.target.value) || 0)} />
            </label>
            <label className="flex items-center gap-1">
              Max ping (ms)
              <input type="number" min={0} className={`${inputClass} w-20`} value={maxPing} onChange={(e) => setMaxPing(Number(e.target.value) || 0)} />
            </label>
            <input className={`${inputClass} w-40`} placeholder="Search" aria-label="Search servers" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className={inputClass} value={sort} onChange={(e) => setSort(e.target.value as 'score' | 'speed' | 'ping')} aria-label="Sort by">
              <option value="score">Sort: score</option>
              <option value="speed">Sort: speed</option>
              <option value="ping">Sort: ping</option>
            </select>
          </div>
          <div className="mt-2 max-h-96 overflow-auto rounded-lg border border-line">
            <table className="w-full text-left text-[12px]" data-testid="vpn-server-table">
              <thead className="sticky top-0 bg-elevated text-muted">
                <tr>
                  <th className="px-2 py-1">Country</th>
                  <th className="px-2 py-1">Server</th>
                  <th className="px-2 py-1">Ping</th>
                  <th className="px-2 py-1">Speed</th>
                  <th className="px-2 py-1">Score</th>
                  <th className="px-2 py-1">Logs</th>
                  <th className="px-2 py-1" />
                </tr>
              </thead>
              <tbody>
                {shown.map((s: VpnServerDto) => (
                  <tr key={s.id} className="border-t border-line" data-testid="vpn-server-row">
                    <td className="px-2 py-1">{s.country}</td>
                    <td className="px-2 py-1">{protocol === 'sstp' ? s.sstpHost : s.ip}</td>
                    <td className="px-2 py-1">{s.pingMs !== null ? `${s.pingMs} ms` : '–'}</td>
                    <td className="px-2 py-1">{s.speedMbps !== null ? `${s.speedMbps} Mbps` : '–'}</td>
                    <td className="px-2 py-1">{s.score.toLocaleString()}</td>
                    <td className="px-2 py-1">{s.logPolicy}</td>
                    <td className="px-2 py-1 text-right">
                      <Btn
                        data-testid="vpn-server-add"
                        onClick={() => {
                          setErr(null);
                          act(vpn.createProfile({ source: 'vpngate', serverId: s.id, protocol }));
                        }}
                      >
                        Add profile
                      </Btn>
                    </td>
                  </tr>
                ))}
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-2 py-3 text-center text-muted">
                      No server matches these filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-[11px] text-muted">Showing up to 100 servers. Adding a profile creates a VPN profile in Windows; you are asked to confirm the first time.</p>
        </>
      )}
    </Box>
  );
}

function CustomBox({ o, act }: { o: VpnOverviewDto; act: (p: Promise<unknown>) => Promise<boolean> }) {
  const info = o.providers.find((p) => p.id === 'custom');
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [server, setServer] = useState('');
  const [protocol, setProtocol] = useState<VpnProtocol>('ikev2');
  const [auth, setAuth] = useState<VpnAuthMethod>('mschapv2');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [psk, setPsk] = useState('');
  return (
    <Box title="Custom server (IKEv2 / SSTP / L2TP)" testId="vpn-custom">
      <Limitations items={info?.limitations ?? []} />
      {!open ? (
        <Btn className="mt-3" data-testid="vpn-custom-open" onClick={() => setOpen(true)}>
          Add a custom server
        </Btn>
      ) : (
        <div className="mt-3 grid max-w-md gap-2">
          <input className={inputClass} placeholder="Profile name" aria-label="Profile name" value={label} onChange={(e) => setLabel(e.target.value)} />
          <input className={inputClass} placeholder="Server address (host name or IPv4)" aria-label="Server address" value={server} onChange={(e) => setServer(e.target.value)} data-testid="vpn-custom-server" />
          <select className={inputClass} value={protocol} onChange={(e) => setProtocol(e.target.value as VpnProtocol)} aria-label="Protocol">
            <option value="ikev2">IKEv2 (user name and password)</option>
            <option value="sstp">SSTP</option>
            <option value="l2tp">L2TP/IPsec</option>
          </select>
          {protocol === 'ikev2' ? (
            <p className="text-[12px] text-muted" data-testid="vpn-ikev2-auth">
              IKEv2 uses EAP (Windows' default, EAP-MSCHAPv2) with the user name and password below. Windows does not allow MS-CHAPv2, CHAP or PAP for IKEv2. Whether rasdial can supply the EAP password is [verify on Windows]; if connecting fails, connect this profile from Windows Settings > Network > VPN. For certificate-based IKEv2, create the profile in Windows Settings.
            </p>
          ) : (
            <select className={inputClass} value={auth === 'eap' ? 'mschapv2' : auth} onChange={(e) => setAuth(e.target.value as VpnAuthMethod)} aria-label="Authentication method">
              <option value="mschapv2">MS-CHAP v2 (recommended)</option>
              <option value="chap">CHAP</option>
              <option value="pap">PAP (weak; avoid)</option>
            </select>
          )}
          <input className={inputClass} placeholder="User name" aria-label="User name" autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
          <input className={inputClass} type="password" placeholder="Password" aria-label="Password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
          {protocol === 'l2tp' && <input className={inputClass} type="password" placeholder="Pre-shared key (optional)" aria-label="Pre-shared key" autoComplete="off" value={psk} onChange={(e) => setPsk(e.target.value)} />}
          {protocol === 'ikev2' && <p className="text-[12px] text-muted">For IKEv2 with a certificate, import the certificate and create the profile in Windows Settings instead; DevBrowser does not set up certificate authentication.</p>}
          <div className="flex gap-2">
            <Btn
              data-testid="vpn-custom-save"
              onClick={() => {
                void act(vpn.createProfile({ source: 'custom', label, server, protocol, auth: protocol === 'ikev2' ? 'eap' : auth === 'eap' ? 'mschapv2' : auth, username, password, ...(protocol === 'l2tp' && psk ? { psk } : {}) })).then((ok) => {
                  if (ok) {
                    setOpen(false);
                    setPassword('');
                    setPsk('');
                    setLabel('');
                  }
                });
              }}
            >
              Create profile
            </Btn>
            <Btn onClick={() => setOpen(false)}>Cancel</Btn>
          </div>
        </div>
      )}
    </Box>
  );
}

function SettingsBox({ o, act }: { o: VpnOverviewDto; act: (p: Promise<unknown>) => Promise<boolean> }) {
  const s = o.settings;
  const [url, setUrl] = useState(s.ipEchoUrl);
  useEffect(() => setUrl(s.ipEchoUrl), [s.ipEchoUrl]);
  return (
    <Box title="Connection checks" testId="vpn-settings">
      <label className="mb-2 flex items-center gap-2">
        <input type="checkbox" checked={s.verifyIp} onChange={(e) => void act(vpn.setSettings({ verifyIp: e.target.checked }))} data-testid="vpn-verify-toggle" />
        Check my public IP address before and after connecting (recommended)
      </label>
      <p className="mb-2 text-[12px] text-muted">
        This is the only way DevBrowser can show that traffic really leaves through the VPN. It makes an HTTPS request to the address below, which therefore sees your public IP address (the real one before connecting, the VPN one after).
        If you turn it off, DevBrowser only reports what Windows says and never shows “verified”.
      </p>
      <div className="mb-3 flex gap-2">
        <input className={`${inputClass} min-w-0 flex-1`} value={url} onChange={(e) => setUrl(e.target.value)} aria-label="IP check address" data-testid="vpn-echo-url" />
        <Btn disabled={url === s.ipEchoUrl} onClick={() => void act(vpn.setSettings({ ipEchoUrl: url }))}>
          Save
        </Btn>
        <Btn onClick={() => void act(vpn.setSettings({ ipEchoUrl: DEFAULT_IP_ECHO_URL }))}>Default</Btn>
      </div>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={s.autoReconnect} onChange={(e) => void act(vpn.setSettings({ autoReconnect: e.target.checked }))} />
        Try to reconnect automatically if the connection drops (at most 3 attempts)
      </label>
    </Box>
  );
}

export function VpnSettings() {
  const { data, error, reload } = useLoader(() => vpn.get());
  const [actionError, setActionError] = useState<string | null>(null);
  // Fast refresh while something is in flight; state pushes also arrive through `data:changed`.
  const phase = data?.state.phase;
  useEffect(() => {
    if (!phase || phase === 'disconnected') return;
    const t = setInterval(reload, 2000);
    return () => clearInterval(t);
  }, [phase, reload]);
  const act = (p: Promise<unknown>): Promise<boolean> =>
    p.then(
      () => {
        setActionError(null);
        reload();
        return true;
      },
      (e: unknown) => {
        setActionError(cleanError(e));
        reload();
        return false;
      },
    );
  const fire = (p: Promise<unknown>): void => void act(p);
  if (error) return <ErrorNote message={error} />;
  if (!data) return <p className="text-muted">Loading…</p>;
  if (!data.supported) {
    return (
      <div data-testid="vpn-unsupported">
        <p className="mb-2 text-[15px] font-semibold">DevVPN requires Windows</p>
        <p className="text-[13px] text-muted">DevVPN controls the VPN client built into Windows 10/11, so it does nothing on this system. No connection is simulated.</p>
      </div>
    );
  }
  return (
    <div>
      <ErrorNote message={actionError} />
      <StatusBox o={data} act={fire} />
      <ProfilesBox o={data} act={fire} />
      <VpnGateBox o={data} act={fire} />
      <CustomBox o={data} act={act} />
      <SettingsBox o={data} act={act} />
    </div>
  );
}
