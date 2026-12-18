import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { PERMISSION_LABELS, type PermissionKind } from '../../../shared/privacy/permissions';
import type { ClearDataRequest, FilterListDto, PermissionEntryDto, PrivacySettingsDto, ShieldSettingsDto } from '../../../shared/privacy/types';
import { Workspaces } from './workspaces';
import { AiSettings, Translation } from './ai';
import { VpnSettings } from './vpn';
import { About, Performance } from './about';
import { Btn, ErrorNote, cleanError, inputClass, useLoader } from '../common/ui';

type Route = '/privacy' | '/permissions' | '/workspaces' | '/ai' | '/vpn' | '/about' | '/performance';

function routeFromPath(path: string): Route {
  const p = path.replace(/\/+$/, '');
  if (p === '/about') return '/about';
  if (p === '/performance') return '/performance';
  return p === '/permissions' ? '/permissions' : p === '/workspaces' ? '/workspaces' : p === '/ai' ? '/ai' : p === '/vpn' ? '/vpn' : '/privacy';
}

function Switch({ on, onChange, label, testId }: { on: boolean; onChange: (v: boolean) => void; label: string; testId?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      data-testid={testId}
      onClick={() => onChange(!on)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? 'bg-primary' : 'bg-line'}`}
    >
      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
    </button>
  );
}

function Section({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="mb-6 rounded-xl border border-line bg-surface p-5">
      <h2 className="mb-3 text-[15px] font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function SettingRow({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 py-2">
      <div className="min-w-0">
        <div>{title}</div>
        {hint && <div className="text-[12px] text-muted">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

function when(ts: number | null): string {
  return ts ? new Date(ts).toLocaleString() : 'never';
}

// ---------------------------------------------------------------- DevShield

function ListRow({ l, onChanged, onError }: { l: FilterListDto; onChanged: () => void; onError: (m: string) => void }) {
  const api = window.devbrowserPage.shield;
  const run = (p: Promise<unknown>): void => {
    p.then(onChanged, (e: unknown) => onError(cleanError(e)));
  };
  const statusText =
    l.status === 'ok' ? `${l.ruleCount.toLocaleString()} rules${l.invalidRuleCount ? `, ${l.invalidRuleCount.toLocaleString()} ignored` : ''}` : l.status === 'pending' ? 'Not downloaded yet' : l.status === 'updating' ? 'Updating...' : l.status === 'disabled' ? 'Off' : 'Error';
  return (
    <li className="rounded-lg border border-line px-3 py-2" data-testid="filter-list" data-list-id={l.id} data-status={l.status}>
      <div className="flex items-center gap-3">
        <Switch on={l.enabled} label={`Use ${l.name}`} onChange={(v) => run(api.setListEnabled(l.id, v))} testId="list-toggle" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">
            {l.name} <span className="text-[11px] font-normal text-muted">({l.category})</span>
          </div>
          <div className="truncate text-[12px] text-muted" title={l.sourceUrl ?? ''}>
            {l.sourceUrl ?? 'No source'}
          </div>
          <div className="text-[12px] text-muted">
            <span data-testid="list-status">{statusText}</span> - updated {when(l.lastUpdatedAt)}
            {l.version ? ` - version ${l.version}` : ''}
          </div>
          {l.lastError && (
            <div className="text-[12px] text-danger" data-testid="list-error">
              {l.lastError}
            </div>
          )}
        </div>
        {l.status === 'ok' && (
          <Btn onClick={() => run(api.rollbackList(l.id))} title="Go back to the previous downloaded version">
            Roll back
          </Btn>
        )}
        {l.kind === 'custom' && (
          <Btn danger onClick={() => run(api.removeList(l.id))}>
            Remove
          </Btn>
        )}
      </div>
    </li>
  );
}

function Shield() {
  const api = window.devbrowserPage.shield;
  const { data, error, reload } = useLoader<ShieldSettingsDto>(() => api.getSettings());
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');
  const [rules, setRules] = useState<string | null>(null);
  const [rulesResult, setRulesResult] = useState<string | null>(null);

  useEffect(() => {
    if (data && rules === null) setRules(data.customRules);
  }, [data, rules]);

  const fail = (e: unknown): void => setErr(typeof e === 'string' ? e : cleanError(e));
  const act = (p: Promise<unknown>): void => {
    setErr(null);
    p.then(reload, fail);
  };

  const updateNow = (): void => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    api.updateNow().then(
      (res) => {
        setBusy(false);
        const failed = res.filter((r) => r.outcome === 'failed');
        setMsg(`${res.length - failed.length} of ${res.length} lists checked${failed.length ? ` - ${failed.length} failed (see below)` : ''}`);
        reload();
      },
      (e: unknown) => {
        setBusy(false);
        fail(e);
      },
    );
  };

  const addList = (): void => {
    setErr(null);
    api.addList(url).then(
      (r) => {
        if (r.error) setErr(`The list was added, but could not be loaded: ${r.error}`);
        else setUrl('');
        reload();
      },
      fail,
    );
  };

  const saveRules = (): void => {
    setErr(null);
    api.setCustomRules(rules ?? '').then(
      (r) => {
        setRulesResult(`${r.rules} rule(s) active${r.invalid.length ? `. Ignored: ${r.invalid.map((i) => `line ${i.line} (${i.reason})`).join(', ')}` : ''}`);
        reload();
      },
      fail,
    );
  };

  if (!data) return <ErrorNote message={error} />;
  return (
    <Section title="DevShield" id="shield">
      <ErrorNote message={err ?? error} />
      <p className="mb-3 text-[12px] text-muted" data-testid="shield-disclaimer">
        DevShield cancels requests that match the filter lists below. It does not block every ad or tracker, and it does not hide page elements (cosmetic filtering is not supported).
      </p>
      <SettingRow title="Block ads and trackers" hint={data.enabled ? 'On for every site except the ones listed under "Sites without protection".' : 'Off: nothing is blocked on any site.'}>
        <Switch on={data.enabled} label="DevShield" testId="shield-global-toggle" onChange={(v) => act(api.setEnabled(v))} />
      </SettingRow>
      <div className="mb-3 text-[12px] text-muted" data-testid="shield-summary">
        {data.activeRules === 0
          ? 'No filter list is loaded yet - nothing is blocked until a list has been downloaded.'
          : `${data.activeRules.toLocaleString()} rules active. Last 7 days (normal windows): ${data.blockedLast7Days.ads} ads, ${data.blockedLast7Days.trackers} trackers, ${data.blockedLast7Days.other} other.`}
      </div>

      <h3 className="mb-2 mt-4 text-[13px] font-semibold">Filter lists</h3>
      <ul className="mb-3 space-y-2">
        {data.lists.map((l) => (
          <ListRow key={l.id} l={l} onChanged={reload} onError={setErr} />
        ))}
      </ul>
      <div className="mb-4 flex items-center gap-3">
        <Btn onClick={updateNow} disabled={busy || data.updating} data-testid="shield-update-now">
          {busy || data.updating ? 'Updating...' : 'Update now'}
        </Btn>
        <span className="text-[12px] text-muted" data-testid="shield-update-msg">
          {msg ?? 'Lists are also checked automatically once a day.'}
        </span>
      </div>

      <h3 className="mb-2 text-[13px] font-semibold">Add a custom list</h3>
      <div className="mb-4 flex gap-2">
        <input className={`${inputClass} flex-1`} placeholder="https://example.org/my-list.txt" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Custom list URL" data-testid="custom-list-url" />
        <Btn onClick={addList} disabled={url.trim() === ''} data-testid="custom-list-add">
          Add list
        </Btn>
      </div>

      <h3 className="mb-2 text-[13px] font-semibold">Custom rules</h3>
      <textarea
        className={`${inputClass} mb-2 h-28 w-full resize-y py-2 font-mono text-[12px]`}
        spellCheck={false}
        placeholder={'||ads.example.com^\n@@||example.com^$script'}
        value={rules ?? ''}
        onChange={(e) => setRules(e.target.value)}
        aria-label="Custom rules"
        data-testid="custom-rules"
      />
      <div className="mb-4 flex items-center gap-3">
        <Btn onClick={saveRules} data-testid="custom-rules-save">
          Save rules
        </Btn>
        <span className="text-[12px] text-muted" data-testid="custom-rules-result">
          {rulesResult ?? 'One rule per line (Adblock Plus syntax). Invalid lines are ignored.'}
        </span>
      </div>

      <h3 className="mb-2 text-[13px] font-semibold">Sites without protection</h3>
      {data.allowlist.length === 0 ? (
        <p className="text-[12px] text-muted" data-testid="allowlist-empty">
          None. Use the shield button in the toolbar to switch protection off for a site.
        </p>
      ) : (
        <ul className="space-y-1">
          {data.allowlist.map((h) => (
            <li key={h} className="flex items-center justify-between rounded-lg border border-line px-3 py-1.5" data-testid="allowlist-row">
              <span>{h}</span>
              <Btn onClick={() => act(api.removeAllowlisted(h))}>Protect again</Btn>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- privacy

function PrivacyOptions() {
  const api = window.devbrowserPage.privacy;
  const { data, error, reload } = useLoader<PrivacySettingsDto>(() => api.get());
  const [err, setErr] = useState<string | null>(null);
  const set = (patch: Partial<PrivacySettingsDto>): void => {
    api.set(patch).then(reload, (e: unknown) => setErr(cleanError(e)));
  };
  if (!data) return <ErrorNote message={error} />;
  return (
    <Section title="Privacy">
      <ErrorNote message={err ?? error} />
      <SettingRow title="Send Do Not Track and Global Privacy Control" hint="Adds the DNT: 1 and Sec-GPC: 1 request headers. Websites decide whether to honour them. The navigator.globalPrivacyControl property is not exposed.">
        <Switch on={data.sendGpc} label="Send Do Not Track and Global Privacy Control" testId="gpc-toggle" onChange={(v) => set({ sendGpc: v })} />
      </SettingRow>
      <SettingRow title="Ask where to save each download" hint="Off: files go straight to your Downloads folder.">
        <Switch on={data.askDownloadLocation} label="Ask where to save each download" testId="ask-download-toggle" onChange={(v) => set({ askDownloadLocation: v })} />
      </SettingRow>
      <SettingRow title="Block third-party cookies" hint="Not available: Electron has no reliable switch for it, and a partial solution would give a false sense of protection.">
        <span className="rounded-full border border-line px-2 py-0.5 text-[11px] text-muted" data-testid="third-party-cookies-unavailable">
          Not available
        </span>
      </SettingRow>
    </Section>
  );
}

const RANGES: { value: ClearDataRequest['range']; label: string }[] = [
  { value: 'hour', label: 'Last hour' },
  { value: 'day', label: 'Last 24 hours' },
  { value: 'week', label: 'Last 7 days' },
  { value: 'month', label: 'Last 30 days' },
  { value: 'all', label: 'All time' },
];

function ClearData() {
  const api = window.devbrowserPage.privacy;
  const [req, setReq] = useState<ClearDataRequest>({ range: 'hour', history: true, cookies: false, cache: false, downloads: false });
  const [result, setResult] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const none = !req.history && !req.cookies && !req.cache && !req.downloads;
  const check = (key: 'history' | 'cookies' | 'cache' | 'downloads', label: string, hint?: string): ReactNode => (
    <label className="flex items-start gap-2 py-1">
      <input type="checkbox" className="mt-1" checked={req[key]} onChange={(e) => setReq({ ...req, [key]: e.target.checked })} data-testid={`clear-${key}`} />
      <span>
        {label}
        {hint && <span className="block text-[12px] text-muted">{hint}</span>}
      </span>
    </label>
  );
  const clear = (): void => {
    setBusy(true);
    setErr(null);
    api.clearData(req).then(
      (r) => {
        setBusy(false);
        const parts = [req.history ? `${r.history} history entries` : '', req.downloads ? `${r.downloads} download entries` : '', r.cookiesAndStorage ? 'cookies and site data' : '', r.cache ? 'cache' : ''].filter(Boolean);
        setResult(`Cleared: ${parts.join(', ')}.`);
      },
      (e: unknown) => {
        setBusy(false);
        setErr(cleanError(e));
      },
    );
  };
  return (
    <Section title="Clear browsing data">
      <ErrorNote message={err} />
      <div className="mb-3 flex items-center gap-3">
        <label htmlFor="clear-range">Time range</label>
        <select id="clear-range" className={inputClass} value={req.range} onChange={(e) => setReq({ ...req, range: e.target.value as ClearDataRequest['range'] })} data-testid="clear-range">
          {RANGES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </div>
      {check('history', 'Browsing history')}
      {check('downloads', 'Download list', 'Only the entries are removed; downloaded files stay on your computer.')}
      {check('cookies', 'Cookies and other site data', 'Always covers all time and signs you out of sites (Electron cannot clear it by time range).')}
      {check('cache', 'Cached images and files', 'Always covers all time.')}
      <div className="mt-3 flex items-center gap-3">
        <Btn danger onClick={clear} disabled={busy || none} data-testid="clear-data-button">
          {busy ? 'Clearing...' : 'Clear data'}
        </Btn>
        {result && (
          <span className="text-[12px] text-muted" data-testid="clear-data-result">
            {result}
          </span>
        )}
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------- permissions

function Permissions() {
  const api = window.devbrowserPage.permissions;
  const { data, error, reload } = useLoader<PermissionEntryDto[]>(() => api.list());
  const [err, setErr] = useState<string | null>(null);
  const run = (p: Promise<unknown>): void => {
    p.then(reload, (e: unknown) => setErr(cleanError(e)));
  };
  const byOrigin = new Map<string, PermissionEntryDto[]>();
  for (const e of data ?? []) byOrigin.set(e.origin, [...(byOrigin.get(e.origin) ?? []), e]);
  return (
    <>
      <ErrorNote message={err ?? error} />
      <Section title="Site permissions">
        <p className="mb-3 text-[12px] text-muted">
          Decisions you chose with "Remember my choice". Sites without an entry ask each time (pop-ups: blocked unless you just clicked). Private windows keep their choices in memory only, so they never appear here.
        </p>
        {data && data.length === 0 && (
          <p className="text-muted" data-testid="permissions-empty">
            No saved decisions.
          </p>
        )}
        <ul className="space-y-3">
          {[...byOrigin.entries()].map(([origin, entries]) => (
            <li key={origin} className="rounded-lg border border-line px-3 py-2" data-testid="permission-site" data-origin={origin}>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium">{origin}</span>
                <Btn onClick={() => run(api.revokeOrigin(origin))}>Reset all</Btn>
              </div>
              <ul>
                {entries.map((e) => (
                  <li key={e.permission} className="flex items-center justify-between py-1" data-testid="permission-entry" data-permission={e.permission} data-setting={e.setting}>
                    <span>
                      {PERMISSION_LABELS[e.permission as PermissionKind]}: <b className={e.setting === 'allow' ? 'text-ok' : 'text-danger'}>{e.setting === 'allow' ? 'Allowed' : 'Blocked'}</b>
                    </span>
                    <Btn onClick={() => run(api.revoke(origin, e.permission))} data-testid="permission-revoke">
                      Revoke
                    </Btn>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        {data && data.length > 0 && (
          <div className="mt-4">
            <Btn danger onClick={() => run(api.clearAll())}>
              Reset all sites
            </Btn>
          </div>
        )}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------- shell

function Settings() {
  const [route, setRoute] = useState<Route>(routeFromPath(window.location.pathname));
  useEffect(() => {
    const onPop = (): void => setRoute(routeFromPath(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // Client-side routing only: page-initiated navigation to devbrowser:// URLs is blocked by design.
  const go = (r: Route): void => {
    window.history.pushState(null, '', r);
    setRoute(r);
  };
  const item = (r: Route, label: string, id: string) => (
    <button
      key={r}
      type="button"
      onClick={() => go(r)}
      data-testid={id}
      className={`block w-full rounded-lg px-3 py-2 text-left hover:bg-hover ${route === r ? 'bg-hover font-semibold' : ''}`}
    >
      {label}
    </button>
  );
  return (
    <div className="flex h-full select-text bg-bg text-fg">
      <nav className="w-56 shrink-0 border-r border-line p-3" aria-label="Settings sections">
        <h1 className="mb-3 px-3 text-lg font-semibold" data-testid="page-title">
          Settings
        </h1>
        {item('/workspaces', 'Workspaces', 'nav-workspaces')}
        {item('/ai', 'AI and translation', 'nav-ai')}
        {item('/vpn', 'DevVPN', 'nav-vpn')}
        {item('/privacy', 'Privacy and security', 'nav-privacy')}
        {item('/permissions', 'Site permissions', 'nav-permissions')}
        {item('/performance', 'Performance', 'nav-performance')}
        {item('/about', 'About and updates', 'nav-about')}
      </nav>
      <main className="min-w-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-3xl px-6 py-6">
          {route === '/workspaces' ? (
            <>
              <h2 className="mb-4 text-xl font-semibold" data-testid="route-title">
                Workspaces
              </h2>
              <Workspaces />
            </>
          ) : route === '/ai' ? (
            <>
              <h2 className="mb-4 text-xl font-semibold" data-testid="route-title">
                AI and translation
              </h2>
              <h3 className="mb-2 text-[15px] font-semibold">DevAI providers</h3>
              <AiSettings />
              <h3 className="mb-2 mt-6 text-[15px] font-semibold">DevTranslate</h3>
              <Translation />
            </>
          ) : route === '/about' ? (
            <>
              <h2 className="mb-4 text-xl font-semibold" data-testid="route-title">
                About and updates
              </h2>
              <About />
            </>
          ) : route === '/performance' ? (
            <>
              <h2 className="mb-4 text-xl font-semibold" data-testid="route-title">
                Performance
              </h2>
              <Performance />
            </>
          ) : route === '/vpn' ? (
            <>
              <h2 className="mb-4 text-xl font-semibold" data-testid="route-title">
                DevVPN
              </h2>
              <VpnSettings />
            </>
          ) : route === '/privacy' ? (
            <>
              <h2 className="mb-4 text-xl font-semibold" data-testid="route-title">
                Privacy and security
              </h2>
              <Shield />
              <PrivacyOptions />
              <ClearData />
            </>
          ) : (
            <>
              <h2 className="mb-4 text-xl font-semibold" data-testid="route-title">
                Site permissions
              </h2>
              <Permissions />
            </>
          )}
        </div>
      </main>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <Settings />
  </StrictMode>,
);
