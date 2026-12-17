import { Trash2 } from 'lucide-react';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { HistoryEntry } from '../../../shared/data/types';
import { Btn, ErrorNote, PageShell, cleanError, hostOf, inputClass } from '../common/ui';

const PAGE = 100;

function dayBounds(value: string): { from: number; to: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const from = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return { from, to: from + 86_400_000 };
}

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const y = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

function History() {
  const [text, setText] = useState('');
  const [day, setDay] = useState('');
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [range, setRange] = useState<'hour' | 'day' | 'week' | 'all'>('all');
  const [tick, setTick] = useState(0);
  const api = window.devbrowserPage.history;

  useEffect(() => {
    const t = setTimeout(() => {
      const b = dayBounds(day);
      api.search({ ...(text.trim() ? { text: text.trim() } : {}), ...(b ?? {}), limit: PAGE }).then(
        (r) => {
          setEntries(r.entries);
          setHasMore(r.hasMore);
          setError(null);
        },
        (e: unknown) => setError(cleanError(e)),
      );
    }, 150);
    return () => clearTimeout(t);
  }, [text, day, tick, api]);

  useEffect(() => window.devbrowserPage.on('data:changed', (k) => k === 'history' && setTick((n) => n + 1)), []);

  const more = (): void => {
    const b = dayBounds(day);
    api.search({ ...(text.trim() ? { text: text.trim() } : {}), ...(b ?? {}), limit: PAGE, offset: entries.length }).then(
      (r) => {
        setEntries((cur) => [...cur, ...r.entries]);
        setHasMore(r.hasMore);
      },
      (e: unknown) => setError(cleanError(e)),
    );
  };

  const remove = (id: string): void => {
    api.delete(id).then(
      () => setEntries((cur) => cur.filter((e) => e.id !== id)),
      (e: unknown) => setError(cleanError(e)),
    );
  };

  const clear = (): void => {
    api.clear(range).then(
      () => {
        setConfirmClear(false);
        setTick((n) => n + 1);
      },
      (e: unknown) => setError(cleanError(e)),
    );
  };

  const groups: { label: string; items: HistoryEntry[] }[] = [];
  for (const e of entries) {
    const label = dayLabel(e.visitedAt);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(e);
    else groups.push({ label, items: [e] });
  }

  return (
    <PageShell title="History">
      <ErrorNote message={error} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input className={`${inputClass} min-w-[220px] flex-1`} placeholder="Search history" aria-label="Search history" value={text} onChange={(e) => setText(e.target.value)} data-testid="history-search" />
        <input type="date" className={inputClass} aria-label="Show a single day" value={day} onChange={(e) => setDay(e.target.value)} data-testid="history-date" />
        {day && <Btn onClick={() => setDay('')}>All dates</Btn>}
        {!confirmClear ? (
          <Btn danger onClick={() => setConfirmClear(true)} data-testid="history-clear-open">
            Clear browsing data
          </Btn>
        ) : (
          <span className="flex items-center gap-2" data-testid="history-clear-confirm">
            <select className={inputClass} value={range} onChange={(e) => setRange(e.target.value as typeof range)} aria-label="Time range">
              <option value="hour">Last hour</option>
              <option value="day">Last 24 hours</option>
              <option value="week">Last 7 days</option>
              <option value="all">All time</option>
            </select>
            <Btn danger onClick={clear} data-testid="history-clear-go">
              Delete
            </Btn>
            <Btn onClick={() => setConfirmClear(false)}>Cancel</Btn>
          </span>
        )}
      </div>
      {entries.length === 0 && <p className="text-muted" data-testid="history-empty">{text || day ? 'No matching history.' : 'No browsing history yet.'}</p>}
      {groups.map((g) => (
        <section key={g.label} className="mb-5">
          <h2 className="mb-1 text-[13px] font-semibold text-muted">{g.label}</h2>
          <ul className="overflow-hidden rounded-xl border border-line bg-surface">
            {g.items.map((e) => (
              <li key={e.id} className="group flex items-center gap-3 border-b border-line px-3 py-2 last:border-b-0 hover:bg-hover" data-testid="history-row">
                <span className="w-12 shrink-0 text-[12px] text-muted">{new Date(e.visitedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
                <a href={e.url} className="min-w-0 flex-1 truncate text-fg hover:underline" title={e.url}>
                  {e.title || e.url}
                </a>
                <span className="hidden max-w-[30%] truncate text-[12px] text-muted sm:block">{hostOf(e.url)}</span>
                <button type="button" aria-label="Remove from history" title="Remove from history" className="rounded p-1 text-muted opacity-0 hover:text-danger focus:opacity-100 group-hover:opacity-100" onClick={() => remove(e.id)}>
                  <Trash2 size={15} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {hasMore && <Btn onClick={more}>Load more</Btn>}
    </PageShell>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <History />
  </StrictMode>,
);
