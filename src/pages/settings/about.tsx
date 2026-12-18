import { useState } from 'react';
import { updateHeadline, type UpdateStateDto } from '../../../shared/updates/types';
import { Btn, ErrorNote, cleanError, useLoader } from '../common/ui';

const page = window.devbrowserPage;

export function About() {
  const { data: info, error, reload } = useLoader(() => page.about.get());
  const [actionError, setActionError] = useState<string | null>(null);
  const [override, setOverride] = useState<UpdateStateDto | null>(null);
  const run = (p: Promise<unknown>): void => {
    setActionError(null);
    p.then(() => {
      setOverride(null);
      reload();
    }).catch((e: unknown) => setActionError(cleanError(e)));
  };
  if (error) return <ErrorNote message={error} />;
  if (!info) return <p className="text-muted">Loading...</p>;
  const u = override ?? info.updates;
  const rows: [string, string][] = [
    ['Version', info.version],
    ['Electron', info.electron],
    ['Chromium', info.chromium],
    ['Node.js', info.node],
    ['V8', info.v8],
    ['Platform', `${info.platform} ${info.arch}`],
    ['Build', info.packaged ? 'installed (packaged)' : 'development'],
  ];
  return (
    <div data-testid="about-page">
      <section className="mb-6 rounded-xl border border-line bg-surface p-5">
        <h3 className="mb-3 text-[15px] font-semibold">DevBrowser</h3>
        <dl className="grid grid-cols-[140px_1fr] gap-y-1 text-[13px]" data-testid="about-versions">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted">{k}</dt>
              <dd data-testid={`about-${k.toLowerCase().replace(/[^a-z]/g, '')}`}>{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-[12px] text-muted">
          DevBrowser is built on Electron and Chromium and uses open-source packages. {info.licensesAvailable ? 'The Chromium and Electron licence files are in the install folder.' : 'Licence files for Chromium and Electron ship with installed builds.'}
        </p>
        <div className="mt-2">
          <Btn disabled={!info.licensesAvailable} onClick={() => run(page.about.openLicenses())} data-testid="about-licenses">
            Show licence files
          </Btn>
        </div>
      </section>

      <section className="mb-6 rounded-xl border border-line bg-surface p-5" data-testid="updates-section">
        <h3 className="mb-3 text-[15px] font-semibold">Updates</h3>
        <p className="text-[13px]" data-testid="update-status" data-phase={u.phase}>
          {updateHeadline(u)}
        </p>
        {u.phase === 'available' && (
          <p className="mt-2 text-[12px] text-muted">Nothing is downloaded until you choose to. DevBrowser never installs an update without asking you first.</p>
        )}
        {u.phase === 'downloaded' && <p className="mt-2 text-[12px] text-muted">Your tabs are restored after the restart.</p>}
        {u.lastCheckedAt && <p className="mt-1 text-[12px] text-muted">Last checked: {new Date(u.lastCheckedAt).toLocaleString()}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Btn
            onClick={() => {
              setOverride({ ...u, phase: 'checking' });
              run(page.updates.check());
            }}
            disabled={u.phase === 'disabled' || u.phase === 'checking' || u.phase === 'downloading' || u.phase === 'downloaded'}
            data-testid="update-check"
          >
            Check for updates
          </Btn>
          {u.phase === 'available' && (
            <Btn onClick={() => run(page.updates.download())} data-testid="update-download">
              Download update
            </Btn>
          )}
          {u.phase === 'downloaded' && (
            <Btn onClick={() => run(page.updates.install())} data-testid="update-install">
              Restart to update
            </Btn>
          )}
        </div>
        <label className="mt-4 flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={u.autoCheck} onChange={(e) => run(page.updates.setAutoCheck(e.target.checked))} data-testid="update-auto" />
          Check for updates automatically (about a minute after start, then every 6 hours)
        </label>
        <p className="mt-1 text-[12px] text-muted">
          Checking contacts GitHub Releases for this project and sends no personal data besides what any web request reveals (your IP address and the app version in the request).
        </p>
        {actionError && <ErrorNote message={actionError} />}
      </section>
    </div>
  );
}

export function Performance() {
  const { data, error, reload } = useLoader(() => page.tabsSettings.get());
  const [err, setErr] = useState<string | null>(null);
  if (error) return <ErrorNote message={error} />;
  if (!data) return <p className="text-muted">Loading...</p>;
  const set = (patch: { discardEnabled?: boolean; discardMinutes?: number }): void => {
    setErr(null);
    page.tabsSettings.set(patch).then(reload, (e: unknown) => setErr(cleanError(e)));
  };
  return (
    <section className="mb-6 rounded-xl border border-line bg-surface p-5" data-testid="performance-section">
      <h3 className="mb-3 text-[15px] font-semibold">Inactive tabs</h3>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={data.discardEnabled} onChange={(e) => set({ discardEnabled: e.target.checked })} data-testid="discard-enabled" />
        Free memory of tabs you have not used for a while
      </label>
      <div className="mt-3 flex items-center gap-2 text-[13px]">
        <span>After</span>
        <select
          className="h-8 rounded-lg border border-line bg-elevated px-2 text-[13px]"
          value={data.discardMinutes}
          disabled={!data.discardEnabled}
          onChange={(e) => set({ discardMinutes: Number(e.target.value) })}
          data-testid="discard-minutes"
        >
          {[...new Set([5, 10, 15, 30, 60, 120, data.discardMinutes])]
            .sort((a, b) => a - b)
            .map((m) => (
              <option key={m} value={m}>
                {m} minutes
              </option>
            ))}
        </select>
        <span>without use</span>
      </div>
      <p className="mt-3 text-[12px] text-muted">
        A discarded tab keeps its title, icon and address and reloads when you click it. DevBrowser never discards the tab you are looking at, pinned tabs, tabs playing sound, or tabs with text you have typed into a form. A page you have partly filled in may lose its position.
      </p>
      {err && <ErrorNote message={err} />}
    </section>
  );
}
