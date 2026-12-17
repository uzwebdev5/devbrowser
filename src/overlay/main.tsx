import { Clock, Globe, Search, Star } from 'lucide-react';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Suggestion } from '../../shared/address-bar/suggestions';
import type { SuggestState } from '../../shared/ipc/api';
import '../styles/index.css';

function Icon({ source }: { source: Suggestion['source'] }) {
  const common = { size: 15, className: 'shrink-0 text-muted' };
  if (source === 'bookmark') return <Star {...common} className="shrink-0 text-warn" />;
  if (source === 'history') return <Clock {...common} />;
  if (source === 'search') return <Search {...common} />;
  return <Globe {...common} />;
}

function Overlay() {
  const [state, setState] = useState<SuggestState>({ items: [], selected: -1 });
  useEffect(() => window.devbrowserOverlay.onState(setState), []);
  return (
    <div role="listbox" aria-label="Address suggestions" data-testid="suggestions" className="h-full overflow-hidden rounded-xl border border-line bg-elevated p-1 shadow-xl">
      {state.items.map((item, i) => (
        <div
          key={`${item.source}:${item.url}`}
          role="option"
          aria-selected={i === state.selected}
          data-testid="suggestion"
          data-source={item.source}
          className={`flex h-[36px] cursor-default items-center gap-2 rounded-lg px-2 ${i === state.selected ? 'bg-hover' : ''}`}
          // mousedown (not click): the address-bar input blurs as soon as this view takes focus.
          onMouseDown={(e) => {
            e.preventDefault();
            window.devbrowserOverlay.choose(i).catch(() => {});
          }}
        >
          <Icon source={item.source} />
          <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{item.title}</span>
          {item.source !== 'search' && item.title !== item.url && <span className="max-w-[45%] truncate text-[12px] text-muted">{item.url.replace(/^https?:\/\//, '')}</span>}
        </div>
      ))}
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <Overlay />
  </StrictMode>,
);
