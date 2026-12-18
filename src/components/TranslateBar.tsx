import { Languages, X } from 'lucide-react';
import { LANGUAGE_NAMES, type TranslateBarAction } from '../../shared/ai/types';
import { useBrowserStore } from '../stores/browser-store';

const name = (c: string | null): string => (c ? (LANGUAGE_NAMES[c] ?? c.toUpperCase()) : 'this language');

/** Offer / progress / result bar under the toolbar for the active tab's page translation (state is owned by main). */
export function TranslateBar() {
  const bar = useBrowserStore((s) => s.translateBar);
  const activeId = useBrowserStore((s) => s.activeId);
  const api = window.devbrowser;
  if (bar.kind === 'none' || ('tabId' in bar && bar.tabId !== activeId)) return null;
  const act = (a: TranslateBarAction): void => {
    api.translate.barAction(bar.tabId, a).catch((e: unknown) => console.error(e instanceof Error ? e.message : e));
  };
  const btn = 'h-7 rounded-md border border-line px-2.5 text-[12px] text-fg hover:bg-hover';
  return (
    <div className="no-drag flex h-[34px] items-center gap-2 border-t border-line bg-elevated px-3 text-[12px] text-fg" data-testid="translate-bar" data-state={bar.kind}>
      <Languages size={15} className="shrink-0 text-primary" />
      {bar.kind === 'offer' && (
        <>
          <span className="min-w-0 flex-1 truncate" data-testid="translate-offer">
            This page looks like {name(bar.sourceLang)}. Translate to {name(bar.target)}?
            {!bar.providerReady && <span className="ml-1 text-warn">No translation provider is set up yet.</span>}
          </span>
          <button type="button" className={`${btn} bg-primary text-white`} data-testid="translate-go" onClick={() => act(bar.providerReady ? 'translate' : 'settings')}>
            {bar.providerReady ? 'Translate' : 'Set up'}
          </button>
          <button type="button" className={btn} onClick={() => act('never-language')}>
            Never for {name(bar.sourceLang)}
          </button>
          <button type="button" className={btn} onClick={() => act('never-site')}>
            Never on this site
          </button>
        </>
      )}
      {bar.kind === 'working' && (
        <span className="flex-1" data-testid="translate-working">
          Translating to {name(bar.target)}… {bar.total > 0 ? `${bar.done} of ${bar.total}` : ''}
        </span>
      )}
      {bar.kind === 'translated' && (
        <>
          <span className="flex-1" data-testid="translate-done">
            {bar.showingOriginal ? 'Showing the original page.' : `Translated to ${name(bar.target)}.`}
          </span>
          <button type="button" className={btn} data-testid="translate-toggle" onClick={() => act('toggle-original')}>
            {bar.showingOriginal ? 'Show translation' : 'Show original'}
          </button>
        </>
      )}
      {bar.kind === 'error' && (
        <>
          <span className="min-w-0 flex-1 truncate text-danger" title={bar.message} data-testid="translate-error">
            {bar.message}
          </span>
          {bar.retryable && (
            <button type="button" className={btn} data-testid="translate-retry" onClick={() => act('retry')}>
              Retry
            </button>
          )}
          <button type="button" className={btn} onClick={() => act('settings')}>
            Settings
          </button>
        </>
      )}
      {bar.kind !== 'working' && (
        <button type="button" aria-label="Close translation bar" className="rounded p-1 hover:bg-hover" data-testid="translate-dismiss" onClick={() => act('dismiss')}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}
