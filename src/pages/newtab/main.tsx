import { Image as ImageIcon, Pencil, Plus, Search, X } from 'lucide-react';
import { StrictMode, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import type { SpeedDialEntry } from '../../../shared/schemas/settings';
import { SPEED_DIAL_MAX } from '../../../shared/schemas/settings';
import { WorkspaceBadge } from '../../components/workspace-icons';
import { ErrorNote, SiteTile, cleanError, hostOf, inputClass, useLoader } from '../common/ui';

const api = window.devbrowserPage.newtab;

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="text-center" data-testid="clock">
      <div className="text-5xl font-light tabular-nums" data-testid="clock-time">
        {now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}
      </div>
      <div className="mt-1 text-[14px] text-muted" data-testid="clock-date">
        {now.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
      </div>
    </div>
  );
}

function Logo() {
  return (
    <div className="flex items-center justify-center gap-3" data-testid="logo">
      <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
        <defs>
          <linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--primary)" />
            <stop offset="1" stopColor="var(--secondary)" />
          </linearGradient>
        </defs>
        <path d="M20 3 35 9v10c0 9.5-6.2 15.6-15 18C11.2 34.6 5 28.5 5 19V9z" fill="url(#lg)" />
        <path d="m15 15-5 5 5 5M25 15l5 5-5 5" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="text-3xl font-semibold tracking-tight">DevBrowser</span>
    </div>
  );
}

function WorkspaceSelector() {
  const { data } = useLoader(() => window.devbrowserPage.workspaces.list());
  const [error, setError] = useState<string | null>(null);
  if (!data || data.workspaces.length === 0) return null;
  return (
    <nav aria-label="Workspaces" className="flex max-w-3xl flex-wrap items-center justify-center gap-2" data-testid="newtab-workspaces">
      {data.workspaces.map((w) => {
        const active = w.id === data.activeId;
        return (
          <button
            key={w.id}
            type="button"
            data-testid="newtab-workspace"
            data-workspace-id={w.id}
            data-active={active ? 'true' : 'false'}
            aria-pressed={active}
            title={active ? `${w.name} (current workspace)` : `Switch to ${w.name}`}
            onClick={() => window.devbrowserPage.workspaces.activate(w.id).catch((e: unknown) => setError(cleanError(e)))}
            className={`flex items-center gap-2 rounded-full border px-3 py-1 text-[13px] ${active ? 'border-primary bg-hover font-semibold' : 'border-line hover:bg-hover'}`}
          >
            <WorkspaceBadge icon={w.icon} color={w.color} size={14} />
            {w.name}
          </button>
        );
      })}
      {error && <span className="w-full text-center text-[12px] text-danger">{error}</span>}
    </nav>
  );
}

function SiteForm({ initial, onSave, onCancel }: { initial?: { title: string; url: string }; onSave: (title: string, url: string) => void; onCancel: () => void }) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [url, setUrl] = useState(initial?.url ?? '');
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    onSave(title, url);
  };
  return (
    <form onSubmit={submit} className="flex w-full max-w-xl flex-wrap items-center gap-2 rounded-xl border border-line bg-elevated p-3" data-testid="site-form">
      <input className={`${inputClass} w-40`} placeholder="Name" aria-label="Shortcut name" value={title} onChange={(e) => setTitle(e.target.value)} />
      <input className={`${inputClass} min-w-[200px] flex-1`} placeholder="https://example.com" aria-label="Shortcut address" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus />
      <button type="submit" className="h-8 rounded-lg bg-primary px-3 text-[13px] text-white">Save</button>
      <button type="button" className="h-8 rounded-lg border border-line px-3 text-[13px]" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function SiteLink({ title, url }: { title: string; url: string }) {
  return (
    <a href={url} className="flex w-[96px] flex-col items-center gap-2 rounded-xl p-2 text-center hover:bg-hover" title={url}>
      <SiteTile title={title} url={url} size={44} />
      <span className="w-full truncate text-[12px]">{title || hostOf(url)}</span>
    </a>
  );
}

function NewTab() {
  const { data, error: loadError, reload } = useLoader(() => api.get());
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<SpeedDialEntry | null>(null);
  const [manage, setManage] = useState(false);
  const fail = (e: unknown): void => setError(cleanError(e));
  const after = (): void => {
    setError(null);
    setAdding(false);
    setEditing(null);
    reload();
  };

  const search = (e: FormEvent): void => {
    e.preventDefault();
    if (query.trim()) api.navigate(query.trim()).catch(fail);
  };

  const dial = data?.speedDial ?? [];
  const bg = data?.backgroundUrl ?? null;

  return (
    <div className="relative h-full overflow-auto bg-bg text-fg select-text" style={bg ? { backgroundImage: `url("${bg}")`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined} data-testid="newtab" data-has-background={bg ? 'true' : 'false'}>
      <div className={`flex min-h-full flex-col items-center gap-7 px-6 py-10 ${bg ? 'bg-black/45 text-white' : ''}`}>
        <WorkspaceSelector />
        <Clock />
        <Logo />
        <form onSubmit={search} className="flex w-full max-w-xl items-center gap-2 rounded-full border border-line bg-elevated px-4 text-fg shadow-lg focus-within:border-primary">
          <Search size={16} className="text-muted" />
          <input
            className="h-11 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted"
            placeholder={`Search ${data?.searchEngineName ?? ''} or enter an address`.replace('  ', ' ')}
            aria-label="Search or enter address"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="newtab-search"
            autoFocus
          />
        </form>
        <ErrorNote message={error ?? loadError} />

        <section className="w-full max-w-3xl" aria-label="Speed dial">
          <div className="mb-2 flex items-center gap-2">
            <h2 className="text-[13px] font-semibold text-muted">Speed dial</h2>
            {dial.length > 0 && (
              <button type="button" className="rounded p-1 text-muted hover:text-fg" aria-label="Edit shortcuts" title="Edit shortcuts" onClick={() => setManage((m) => !m)}>
                <Pencil size={13} />
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1" data-testid="speed-dial">
            {dial.map((s) => (
              <div key={s.id} className="relative" data-testid="speed-dial-item">
                <SiteLink title={s.title} url={s.url} />
                {manage && (
                  <span className="absolute right-0 top-0 flex gap-0.5">
                    <button type="button" aria-label={`Edit ${s.title}`} className="rounded bg-elevated p-1 text-fg" onClick={() => setEditing(s)}>
                      <Pencil size={11} />
                    </button>
                    <button type="button" aria-label={`Remove ${s.title}`} className="rounded bg-elevated p-1 text-danger" onClick={() => api.removeSite(s.id).then(after, fail)}>
                      <X size={11} />
                    </button>
                  </span>
                )}
              </div>
            ))}
            {dial.length < SPEED_DIAL_MAX && !adding && (
              <button type="button" onClick={() => setAdding(true)} className="flex w-[96px] flex-col items-center gap-2 rounded-xl p-2 text-center hover:bg-hover" data-testid="speed-dial-add">
                <span className="flex h-11 w-11 items-center justify-center rounded-lg border border-dashed border-line text-muted">
                  <Plus size={20} />
                </span>
                <span className="text-[12px] text-muted">Add shortcut</span>
              </button>
            )}
          </div>
          {adding && <SiteForm onSave={(t, u) => api.addSite(t, u).then(after, fail)} onCancel={() => setAdding(false)} />}
          {editing && <SiteForm initial={editing} onSave={(t, u) => api.updateSite(editing.id, t, u).then(after, fail)} onCancel={() => setEditing(null)} />}
        </section>

        {data && data.recent.length > 0 && (
          <section className="w-full max-w-3xl" aria-label="Recent sites">
            <h2 className="mb-2 text-[13px] font-semibold text-muted">Recent sites</h2>
            <div className="flex flex-wrap gap-1" data-testid="recent-sites">
              {data.recent.map((s) => (
                <SiteLink key={s.url} title={s.title} url={s.url} />
              ))}
            </div>
          </section>
        )}

        {data && data.bookmarks.length > 0 && (
          <section className="w-full max-w-3xl" aria-label="Bookmarks">
            <h2 className="mb-2 text-[13px] font-semibold text-muted">Bookmarks</h2>
            <div className="flex flex-wrap gap-1" data-testid="newtab-bookmarks">
              {data.bookmarks.map((s) => (
                <SiteLink key={s.url} title={s.title} url={s.url} />
              ))}
            </div>
          </section>
        )}
      </div>
      <div className="fixed bottom-3 right-3 flex items-center gap-2 text-[12px]">
        {bg && (
          <button type="button" className="rounded-lg border border-line bg-elevated px-3 py-1.5 text-fg hover:bg-hover" onClick={() => api.clearBackground().then(after, fail)}>
            Remove background
          </button>
        )}
        <button type="button" className="flex items-center gap-1 rounded-lg border border-line bg-elevated px-3 py-1.5 text-fg hover:bg-hover" onClick={() => api.chooseBackground().then(after, fail)} data-testid="choose-background">
          <ImageIcon size={13} />
          Choose background
        </button>
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <NewTab />
  </StrictMode>,
);
