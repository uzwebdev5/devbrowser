import { ArrowLeft, ArrowRight, Download, EllipsisVertical, RotateCw, Star, X } from 'lucide-react';
import type { MouseEvent } from 'react';
import { zoomPercent } from '../../shared/browser/zoom';
import { selectActiveTab, useBrowserStore } from '../stores/browser-store';
import { AddressBar } from './AddressBar';
import { IconButton } from './IconButton';

export function Toolbar() {
  const tab = useBrowserStore(selectActiveTab);
  const api = window.devbrowser;
  const downloads = useBrowserStore((st) => st.downloads);
  const canBookmark = !!tab && /^https?:\/\//i.test(tab.url);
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
      <IconButton
        label={tab?.bookmarked ? 'Remove bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)'}
        disabled={!canBookmark}
        onClick={() => tab && run(api.bookmarks.toggleCurrent(tab.id))}
        data-testid="bookmark-star"
        data-bookmarked={tab?.bookmarked ? 'true' : 'false'}
      >
        <Star size={16} className={tab?.bookmarked ? 'fill-warn text-warn' : ''} />
      </IconButton>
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
      <IconButton
        label={downloads.active > 0 ? `Downloads: ${downloads.active} in progress (Ctrl+J)` : 'Downloads (Ctrl+J)'}
        onClick={() => run(api.app.openPage('downloads'))}
        className="relative"
        data-testid="downloads-indicator"
        data-active={downloads.active}
      >
        <Download size={16} className={downloads.active > 0 ? 'text-primary' : ''} />
        {downloads.active > 0 && (
          <span className="absolute inset-x-1.5 bottom-0.5 h-[3px] overflow-hidden rounded-full bg-line" aria-hidden="true">
            <span className="block h-full bg-primary" style={{ width: `${Math.round((downloads.progress ?? 0.15) * 100)}%` }} />
          </span>
        )}
        {downloads.active === 0 && downloads.completedUnseen > 0 && (
          <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-ok" aria-label="Download finished" />
        )}
      </IconButton>
      <IconButton label="Menu" onClick={openMenu}>
        <EllipsisVertical size={17} />
      </IconButton>
    </div>
  );
}
