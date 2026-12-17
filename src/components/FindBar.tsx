import { CaseSensitive, ChevronDown, ChevronUp, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { selectActiveTab, useBrowserStore } from '../stores/browser-store';
import { IconButton } from './IconButton';

export function FindBar() {
  const tab = useBrowserStore(selectActiveTab);
  const result = useBrowserStore((s) => s.findResult);
  const focusToken = useBrowserStore((s) => s.findFocusToken);
  const closeFind = useBrowserStore((s) => s.closeFind);
  const [text, setText] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const api = window.devbrowser;

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusToken]);

  const run = (p: Promise<unknown>): void => {
    p.catch((e: unknown) => console.error(e instanceof Error ? e.message : e));
  };

  const start = (value: string, opts: { forward?: boolean; findNext?: boolean; matchCase?: boolean }): void => {
    if (!tab) return;
    if (value.length === 0) {
      run(api.find.stop(tab.id));
      useBrowserStore.getState().setFindResult(null);
      return;
    }
    run(api.find.start({ tabId: tab.id, text: value, matchCase, ...opts }));
  };

  const close = (): void => {
    if (tab) run(api.find.stop(tab.id));
    closeFind();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      start(text, { forward: !e.shiftKey, findNext: true });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };

  const hasResult = result && text.length > 0;
  return (
    <div className="no-drag flex h-10 items-center justify-end gap-1 border-t border-line bg-surface px-3">
      <input
        ref={inputRef}
        type="text"
        value={text}
        spellCheck={false}
        aria-label="Find in page"
        placeholder="Find in page"
        className="h-7 w-64 rounded-md border border-line bg-elevated px-2 text-[13px] text-fg outline-none focus:border-primary"
        onChange={(e) => {
          setText(e.target.value);
          start(e.target.value, { findNext: false });
        }}
        onKeyDown={onKeyDown}
      />
      <span className="w-14 text-center text-[12px] text-muted" aria-live="polite">
        {hasResult ? `${result.activeMatchOrdinal}/${result.matches}` : text ? '0/0' : ''}
      </span>
      <IconButton
        label="Match case"
        className={matchCase ? 'bg-hover text-primary' : ''}
        aria-pressed={matchCase}
        onClick={() => {
          const next = !matchCase;
          setMatchCase(next);
          if (tab && text) run(api.find.start({ tabId: tab.id, text, matchCase: next }));
        }}
      >
        <CaseSensitive size={17} />
      </IconButton>
      <IconButton label="Previous match (Shift+Enter)" onClick={() => start(text, { forward: false, findNext: true })}>
        <ChevronUp size={17} />
      </IconButton>
      <IconButton label="Next match (Enter)" onClick={() => start(text, { forward: true, findNext: true })}>
        <ChevronDown size={17} />
      </IconButton>
      <IconButton label="Close find (Esc)" onClick={close}>
        <X size={17} />
      </IconButton>
    </div>
  );
}
