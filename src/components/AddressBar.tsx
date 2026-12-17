import { Info, Lock, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { displayUrl } from '../../shared/address-bar/url-policy';
import type { SecurityKind } from '../../shared/browser/types';
import { selectActiveTab, useBrowserStore } from '../stores/browser-store';

function SecurityIndicator({ kind }: { kind: SecurityKind }) {
  switch (kind) {
    case 'secure':
      return (
        <span title="Connection is secure (HTTPS)" className="flex items-center text-ok" data-testid="security-secure">
          <Lock size={14} />
        </span>
      );
    case 'insecure':
      return (
        <span title="Not secure: this page uses HTTP" className="flex items-center gap-1 text-warn" data-testid="security-insecure">
          <TriangleAlert size={14} />
          <span className="text-[11px]">Not secure</span>
        </span>
      );
    case 'error':
      return (
        <span title="This page could not be loaded securely" className="flex items-center text-danger" data-testid="security-error">
          <ShieldAlert size={14} />
        </span>
      );
    default:
      return (
        <span title="DevBrowser page" className="flex items-center text-primary" data-testid="security-internal">
          <Info size={14} />
        </span>
      );
  }
}

export function AddressBar() {
  const tab = useBrowserStore(selectActiveTab);
  const focusToken = useBrowserStore((s) => s.addressFocusToken);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const shown = tab ? displayUrl(tab.url) : '';

  useEffect(() => {
    if (focusToken > 0) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [focusToken]);

  // Leaving the tab (or finishing a navigation) discards a stale draft/error.
  useEffect(() => {
    setEditing(false);
    setError(null);
  }, [tab?.id]);

  const submit = (): void => {
    if (!tab) return;
    const input = draft;
    window.devbrowser.nav
      .navigate(tab.id, input)
      .then(() => {
        setError(null);
        setEditing(false);
        inputRef.current?.blur();
      })
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message.replace(/^[A-Z_]+: /, '') : 'Navigation failed';
        setError(msg);
      });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      setEditing(false);
      setError(null);
      inputRef.current?.blur();
    }
  };

  return (
    <div
      className={`no-drag relative flex h-8 min-w-0 flex-1 items-center gap-2 rounded-full border bg-elevated px-3 transition-colors focus-within:border-primary ${
        error ? 'border-danger' : 'border-line'
      }`}
    >
      {tab && <SecurityIndicator kind={tab.security} />}
      <input
        ref={inputRef}
        type="text"
        spellCheck={false}
        autoComplete="off"
        aria-label="Address bar"
        placeholder="Search or enter address"
        className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-muted"
        value={editing ? draft : shown}
        onFocus={(e) => {
          setDraft(shown);
          setEditing(true);
          setError(null);
          e.currentTarget.select();
        }}
        onBlur={() => setEditing(false)}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
        onKeyDown={onKeyDown}
      />
      {error && (
        <span role="alert" className="shrink-0 text-[11px] text-danger">
          {error}
        </span>
      )}
    </div>
  );
}
