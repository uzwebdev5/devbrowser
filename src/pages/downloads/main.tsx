import { FolderOpen, Pause, Play, Trash2, X } from 'lucide-react';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DownloadDto } from '../../../shared/downloads/types';
import { Btn, ErrorNote, PageShell, cleanError } from '../common/ui';

function size(n: number | null): string {
  if (n === null) return '?';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

function status(d: DownloadDto): string {
  switch (d.state) {
    case 'in_progress':
      return `${size(d.receivedBytes)} of ${size(d.totalBytes)}`;
    case 'paused':
      return `Paused, ${size(d.receivedBytes)} of ${size(d.totalBytes)}`;
    case 'completed':
      return d.fileMissing ? 'File moved or deleted' : `${size(d.receivedBytes)} - Completed`;
    case 'cancelled':
      return 'Cancelled';
    case 'interrupted':
      return 'Interrupted';
    default:
      return d.error ?? 'Failed';
  }
}

function Downloads() {
  const [items, setItems] = useState<DownloadDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const api = window.devbrowserPage.downloads;

  useEffect(() => {
    api.list().then(setItems, (e: unknown) => setError(cleanError(e)));
    return window.devbrowserPage.on('downloads:updated', setItems);
  }, [api]);

  const act = (p: Promise<unknown>): void => {
    p.then(
      () => setError(null),
      (e: unknown) => setError(cleanError(e)),
    );
  };

  return (
    <PageShell title="Downloads" actions={<Btn onClick={() => act(api.clearFinished())} data-testid="downloads-clear">Clear finished</Btn>}>
      <ErrorNote message={error} />
      {items.length === 0 && <p className="text-muted" data-testid="downloads-empty">No downloads yet.</p>}
      <ul className="space-y-2">
        {items.map((d) => {
          const pct = d.totalBytes ? Math.min(100, Math.round((d.receivedBytes / d.totalBytes) * 100)) : null;
          const active = d.state === 'in_progress' || d.state === 'paused';
          return (
            <li key={d.id} className="rounded-xl border border-line bg-surface px-4 py-3" data-testid="download-row" data-state={d.state} data-filename={d.filename}>
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium" title={d.savePath}>
                    {d.filename}
                  </div>
                  <div className="truncate text-[12px] text-muted" title={d.url}>
                    {d.url}
                  </div>
                  <div className="mt-1 text-[12px] text-muted" data-testid="download-status">
                    {status(d)}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {d.canPause && (
                    <Btn aria-label="Pause" title="Pause" onClick={() => act(api.pause(d.id))}>
                      <Pause size={14} />
                    </Btn>
                  )}
                  {d.canResume && (
                    <Btn aria-label="Resume" title="Resume" onClick={() => act(api.resume(d.id))}>
                      <Play size={14} />
                    </Btn>
                  )}
                  {active && (
                    <Btn aria-label="Cancel" title="Cancel" onClick={() => act(api.cancel(d.id))}>
                      <X size={14} />
                    </Btn>
                  )}
                  {d.state === 'completed' && !d.fileMissing && (
                    <Btn onClick={() => act(api.open(d.id))} data-testid="download-open">
                      Open
                    </Btn>
                  )}
                  {d.state === 'completed' && (
                    <Btn aria-label="Show in folder" title="Show in folder" onClick={() => act(api.showInFolder(d.id))}>
                      <FolderOpen size={14} />
                    </Btn>
                  )}
                  {!active && (
                    <Btn aria-label="Remove from list" title="Remove from list (the file is kept)" onClick={() => act(api.remove(d.id))}>
                      <Trash2 size={14} />
                    </Btn>
                  )}
                </div>
              </div>
              {active && (
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100}>
                  <div className={`h-full ${d.state === 'paused' ? 'bg-muted' : 'bg-primary'}`} style={{ width: `${pct ?? 15}%` }} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </PageShell>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <Downloads />
  </StrictMode>,
);
