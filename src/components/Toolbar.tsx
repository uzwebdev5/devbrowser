import { ArrowLeft, ArrowRight, EllipsisVertical, RotateCw, X } from 'lucide-react';
import type { MouseEvent } from 'react';
import { zoomPercent } from '../../shared/browser/zoom';
import { selectActiveTab, useBrowserStore } from '../stores/browser-store';
import { AddressBar } from './AddressBar';
import { IconButton } from './IconButton';

export function Toolbar() {
  const tab = useBrowserStore(selectActiveTab);
  const api = window.devbrowser;
  const run = (p: Promise<unknown>): void => {
    p.catch((e: unknown) => console.error(e instanceof Error ? e.message : e));
  };

  const openMenu = (e: MouseEvent<HTMLButtonElement>): void => {
    const r = e.currentTarget.getBoundingClientRect();
    run(api.menu.openApp(r.right - 4, r.bottom + 2));
  };

  return (
    <div className="no-drag flex h-[42px] items-center gap-1 bg-surface px-2">
      <IconButton label="Back (Alt+Left)" disabled={!tab?.canGoBack} onClick={() => tab && run(api.nav.back(tab.id))}>
        <ArrowLeft size={17} />
      </IconButton>
      <IconButton label="Forward (Alt+Right)" disabled={!tab?.canGoForward} onClick={() => tab && run(api.nav.forward(tab.id))}>
        <ArrowRight size={17} />
      </IconButton>
      {tab?.loading ? (
        <IconButton label="Stop loading" onClick={() => run(api.nav.stop(tab.id))}>
          <X size={17} />
        </IconButton>
      ) : (
        <IconButton label="Reload (Ctrl+R)" disabled={!tab} onClick={() => tab && run(api.nav.reload(tab.id))}>
          <RotateCw size={16} />
        </IconButton>
      )}
      <AddressBar />
      {tab && tab.zoom !== 1 && (
        <button
          type="button"
          title="Zoom level. Click to reset (Ctrl+0)"
          aria-label={`Zoom ${zoomPercent(tab.zoom)} percent, click to reset`}
          className="no-drag h-7 shrink-0 rounded-md bg-elevated px-2 text-[12px] text-fg hover:bg-hover"
          onClick={() => run(api.zoom.reset(tab.id))}
        >
          {zoomPercent(tab.zoom)}%
        </button>
      )}
      <IconButton label="Menu" onClick={openMenu}>
        <EllipsisVertical size={17} />
      </IconButton>
    </div>
  );
}
