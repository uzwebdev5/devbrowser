import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import '../../styles/index.css';

/** Page chrome shared by the internal pages: scrollable body (the global styles lock the document). */
export function PageShell({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="h-full select-text overflow-auto bg-bg text-fg">
      <div className="mx-auto max-w-4xl px-6 py-6">
        <div className="mb-5 flex items-center gap-3">
          <h1 className="flex-1 text-xl font-semibold" data-testid="page-title">
            {title}
          </h1>
          {actions}
        </div>
        {children}
      </div>
    </div>
  );
}

export function Btn({ children, danger, ...rest }: { children: ReactNode; danger?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={`h-8 shrink-0 rounded-lg border px-3 text-[13px] transition-colors hover:bg-hover disabled:cursor-default disabled:opacity-40 ${danger ? 'border-danger text-danger' : 'border-line text-fg'} ${rest.className ?? ''}`}
    >
      {children}
    </button>
  );
}

export const inputClass = 'h-8 rounded-lg border border-line bg-elevated px-3 text-[13px] text-fg outline-none placeholder:text-muted focus:border-primary';

/** Runs `load` now, and again whenever `refresh` fires (page event or tab becoming visible). Errors surface in `error`. */
export function useLoader<T>(load: () => Promise<T>, deps: unknown[] = []): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const run = useCallback(() => {
    loadRef.current().then(
      (d) => {
        setData(d);
        setError(null);
      },
      (e: unknown) => setError(cleanError(e)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(run, [run, ...deps]);
  useEffect(() => {
    const onVis = (): void => {
      if (document.visibilityState === 'visible') run();
    };
    document.addEventListener('visibilitychange', onVis);
    const off = window.devbrowserPage.on('data:changed', () => run());
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      off();
    };
  }, [run]);
  return { data, error, reload: run };
}

export function cleanError(e: unknown): string {
  return e instanceof Error ? e.message.replace(/^[A-Z_]+: /, '') : 'Something went wrong';
}

export function ErrorNote({ message }: { message: string | null }) {
  return message ? (
    <p role="alert" className="mb-3 rounded-lg border border-danger px-3 py-2 text-[13px] text-danger">
      {message}
    </p>
  ) : null;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Colour-coded letter tile (no remote favicon requests from internal pages). */
export function SiteTile({ title, url, size = 36 }: { title: string; url: string; size?: number }) {
  const host = hostOf(url);
  let h = 0;
  for (const ch of host) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (
    <span
      aria-hidden="true"
      className="flex shrink-0 items-center justify-center rounded-lg font-semibold text-white"
      style={{ width: size, height: size, background: `hsl(${h} 55% 42%)`, fontSize: size * 0.42 }}
    >
      {(title || host).trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}
