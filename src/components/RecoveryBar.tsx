import { AlertTriangle } from 'lucide-react';
import { useBrowserStore } from '../stores/browser-store';

/** Shown after an unclean exit. Restored tabs are informational; an offer asks before reopening anything. */
export function RecoveryBar() {
  const bar = useBrowserStore((s) => s.recovery);
  if (!bar) return null;
  const api = window.devbrowser;
  const act = (a: 'restore' | 'dismiss'): void => {
    api.session.recoveryAction(a).catch((e: unknown) => console.error(e instanceof Error ? e.message : e));
  };
  const btn = 'h-7 rounded-md border border-line px-2.5 text-[12px] text-fg hover:bg-hover';
  return (
    <div className="no-drag flex h-[34px] items-center gap-2 border-t border-line bg-elevated px-3 text-[12px] text-fg" data-testid="recovery-bar" data-kind={bar.kind}>
      <AlertTriangle size={15} className="shrink-0 text-warn" />
      <span className="min-w-0 flex-1 truncate" data-testid="recovery-text">
        {bar.kind === 'offer'
          ? `DevBrowser didn't shut down correctly. Restore your ${bar.tabCount} ${bar.tabCount === 1 ? 'tab' : 'tabs'}?`
          : `DevBrowser didn't shut down correctly. Your ${bar.tabCount} ${bar.tabCount === 1 ? 'tab was' : 'tabs were'} restored.`}
      </span>
      {bar.kind === 'offer' && (
        <button type="button" className={`${btn} bg-primary text-white`} data-testid="recovery-restore" onClick={() => act('restore')}>
          Restore tabs
        </button>
      )}
      <button type="button" className={btn} data-testid="recovery-dismiss" onClick={() => act('dismiss')}>
        {bar.kind === 'offer' ? 'Start fresh' : 'Dismiss'}
      </button>
    </div>
  );
}
